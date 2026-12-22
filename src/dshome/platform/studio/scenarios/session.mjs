import { scenarioActions, trialData } from './model.mjs';

function stale() {
  throw Object.assign(new Error('情景或工作台已变更，请重新读取'),{code:'STALE'});
}

export function reset(board, list, selected = 'current', history = null) {
  const { id,revision } = board;
  return {id,revision,open:true,list,selected,history,against:selected==='current'?'original':'current',
    draft:null,dirty:false,pending:false,error:'',confirm:'',page:0};
}

export function previewData(board, state, data) {
  const source = state.history ?? board;
  if (source.id !== board.id || state.id !== board.id || state.revision !== board.revision) stale();
  function resolve(key) {
    if (key === 'original') return source.base;
    if (key === 'current') return source === board ? data : source.data;
    const scenario = key === 'draft' ? state.draft : state.list.find(item => item.id === key);
    if (!scenario || scenario.baselineRevision !== source.revision) stale();
    return scenario.deltas.length ? trialData(source,scenario) : source.data;
  }
  return {data:resolve(state.selected),reference:resolve(state.against)};
}

export async function readScenarios(run,board) {
  const {scenarios} = await run({action:'scenarios',id:board.id});
  return scenarios;
}

export async function selectScenario(run,board,list,key) {
  if (key === 'original' || key === 'current') return reset(board,list,key);
  const item = list.find(s => s.id === key);
  if (!item) stale();
  const history = item.baselineRevision !== board.revision ?
    await run({action:'get',id:board.id,revision:item.baselineRevision}) : null;
  if (history && history.id !== board.id) stale();
  scenarioActions(history ?? board,item);
  return reset(board,list,key,history);
}

function same(saved, scenario, version) {
  if (!saved || saved.version !== version || saved.name !== scenario.name || saved.baselineRevision !== scenario.baselineRevision ||
      saved.deltas.length !== scenario.deltas.length) return false;
  return scenario.deltas.every((delta,i) => ['table','id','field','value'].every(k => delta[k] === saved.deltas[i][k]));
}

// One attempt only. An ambiguous acknowledgement can be reconciled by UUID + version
// and exact delta contents, never by title and never by blindly repeating the write.
export async function persistScenario(run,board,item,remove = false) {
  const {id,revision:expectedRevision} = board;
  if (!remove) scenarioActions(board,item);
  const request = remove ? {action:'deleteScenario',id,expectedRevision,scenarioId:item.id,version:item.version} :
    {action:'saveScenario',id,expectedRevision,scenario:item};
  let list;
  try { list = (await run(request)).scenarios; }
  catch (error) {
    if (['DENIED','INVALID','CAPACITY','STALE'].includes(error?.code)) throw error;
    try { list = await readScenarios(run,board); }
    catch { throw Object.assign(new Error('情景写入结果待核对'),{code:'UNCERTAIN'}); }
  }
  const saved = list.find(s => s.id === item.id);
  if (remove ? !!saved : !same(saved,item,item.version+1)) stale();
  return reset(board,list,remove ? 'current' : item.id);
}

// Recheck the live board and branch before staging any changes in the tab. The actual
// board save remains an explicit, version-checked command owned by the client.
export async function application(run,board,item) {
  const actions = scenarioActions(board,item);
  const list = await readScenarios(run,board);
  if (!same(list.find(s => s.id === item.id),item,item.version)) stale();
  const latest = await run({action:'get',id:board.id});
  if (latest.id !== board.id || latest.revision !== board.revision) stale();
  return actions;
}
