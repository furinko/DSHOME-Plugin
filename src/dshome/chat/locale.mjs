const labels = {
  toolkit: ['会话工具箱', 'Chat tools'], close: ['关闭', 'Close'],
  turns: ['回合摘要', 'Turns'], notices: ['提醒设置', 'Reminders'],
  turnSearch: ['搜索提问、回复或 #回合号', 'Search prompts, replies or #turn'],
  jump: ['预览摘要', 'Preview excerpt'],
  jumpTurn: ['跳正文', 'Jump to turn'],
  prevMatch: ['上一个匹配', 'Previous match'], nextMatch: ['下一个匹配', 'Next match'],
  unmountedTurn: ['该回合尚未挂载到当前视图，可先预览摘要。', 'That turn is not mounted in the current view yet. Preview the excerpt instead.'],
  noticeCompletion: ['当前回合已完成', 'Current turn finished'],
  noticeBackground: ['有后台会话已完成', 'Background session finished'],
  noticeApproval: ['有操作等待确认，模型已暂停', 'Action awaiting approval; model is paused'],
  noticeQuestion: ['有提问等待回答，模型已暂停', 'Question awaiting answer; model is paused'],
  noticeView: ['查看', 'View'],
  current: ['搜索本会话已加载回合：Enter 预览摘要，点「跳正文」直达原对话。', 'Search loaded turns: press Enter to preview an excerpt, or use "Jump to turn" to open it in chat.'],
  noLoaded: ['本会话尚无已加载的回合。', 'No turns loaded in this chat.'],
  noTurns: ['没有匹配的回合', 'No matching turns'], matches: ['匹配', 'Matches'],
  turn: ['回合', 'Turn'], showMore: ['显示更多', 'Show more'],
  prompt: ['提问', 'Prompt'], reply: ['回复', 'Reply'], noExcerpt: ['暂无摘要', 'No excerpt'],
  enabled: ['页内提醒', 'In-page reminders'], notifyOnTurnCompletion: ['当前回合结束', 'Current turn ended'],
  notifyOnBackground: ['其他会话结束', 'Other session ended'], notifyOnApproval: ['等待确认', 'Approval requested'],
  notifyOnUserQuestion: ['等待回答', 'Answer requested'], sound: ['提示音', 'Chime'],
  endings: ['运行结束（含中止）', 'Run ended (including stops)'], requests: ['需要你处理', 'Needs your input'],
  audioPrefs: ['声音', 'Sound'], prefsFailed: ['设置仅在本页生效，未能写入本机。', 'Could not save preferences beyond this page.'],
  paused: ['提醒已关闭，保留下方选项。', 'Reminders off. Your choices are retained.'],
  noEvents: ['尚未选择提醒事件。', 'No reminder events selected.'],
  silent: ['仅在工具箱入口提示，不播放声音。', 'Visual reminders only. Sound is off.'],
  soundOn: ['已开启提示音。', 'Chime enabled.'],
  muted: ['浏览器暂时无法播放提示音，仍会显示页内提示。', 'Chime unavailable. Visual reminders still work.'],
  disconnected: ['会话状态暂不可用，恢复连接后继续提醒。', 'Waiting for session status to resume reminders.'],
};

const dictionary = index => Object.fromEntries(Object.entries(labels).map(([key, pair]) => [key, pair[index]]));
export const toolsZh = dictionary(0);
export const toolsEn = dictionary(1);
