// Synthetic fixtures for the isolated UI consistency audit. They are pure data:
// no Host, profile, network or user data is read or written.
export const DEMO_BOARD_ID = 'b-demo';

export function demoDefinition() {
  return {
    version: 3,
    name: '季度合同复盘台',
    tables: [
      {
        key: 'contracts', label: '合同', primary: 'code', fields: [
          { key: 'code', label: '编号', type: 'text' },
          { key: 'title', label: '标题', type: 'text' },
          { key: 'counterparty', label: '相对方', type: 'text' },
          { key: 'status', label: '状态', type: 'enum', options: ['待审', '已审'], default: '待审', transitions: [['待审', '已审']] },
          { key: 'risk_level', label: '风险', type: 'enum', options: ['低', '中', '高'], default: '低' },
          { key: 'score', label: '评分', type: 'number', formula: 'if(status == "已审", 1, 0)' },
        ],
      },
      {
        key: 'reports', label: '报告', primary: 'report_code', fields: [
          { key: 'report_code', label: '报告编号', type: 'text' },
          { key: 'contract_code', label: '合同编号', type: 'text' },
          { key: 'summary', label: '摘要', type: 'text' },
          { key: 'content', label: '正文', type: 'longtext' },
        ],
      },
    ],
    views: [
      { key: 'contracts_table', title: '合同列表', kind: 'table', table: 'contracts' },
      { key: 'contracts_board', title: '按状态推进', kind: 'board', table: 'contracts', group: 'status' },
      { key: 'contracts_form', title: '登记合同', kind: 'form', table: 'contracts' },
      { key: 'reports_table', title: '审阅报告', kind: 'table', table: 'reports' },
    ],
    extensions: [{ key: 'execution', version: 1 }],
    execution: {
      roles: [{
        key: 'contract_reviewer', label: '合同审阅员',
        instructions: '只按本角色职责审阅合同并起草报告。',
        grants: {
          read: [
            { table: 'contracts', fields: ['code', 'title', 'counterparty', 'status', 'risk_level', 'score'] },
            { table: 'reports', fields: ['report_code', 'contract_code', 'summary', 'content'] },
          ],
          projectRead: true, draftWrite: true,
          propose: {
            create: [{ table: 'reports', fields: ['report_code', 'contract_code', 'summary', 'content'] }],
            update: [{ table: 'contracts', fields: ['risk_level', 'status'] }],
          },
        },
        limits: { maxSteps: 12, maxCalls: 24, timeoutMs: 120000, maxTokensPerRun: 50000 },
      }],
      tasks: [{
        key: 'review_contract', label: '审阅合同并起草报告', role: 'contract_reviewer',
        goal: '阅读所选合同及授权资料，输出审阅报告草稿并提议字段更新，等待人工批准。',
        inputs: [{ key: 'contract', label: '选择合同', table: 'contracts', multiple: false, required: true }],
        allowRoot: false,
      }],
    },
  };
}

export function demoData() {
  return {
    contracts: [
      { _id: 'c1', code: 'C-1001', title: '华东仓储续租', counterparty: '甲物流', status: '待审', risk_level: '中' },
      { _id: 'c2', code: 'C-1002', title: '云服务年度采购', counterparty: '乙科技', status: '已审', risk_level: '低' },
      { _id: 'c3', code: 'C-1003', title: '设备维保框架', counterparty: '丙设备', status: '待审', risk_level: '高' },
    ],
    reports: [
      { _id: 'r1', report_code: 'R-01', contract_code: 'C-1001', summary: '付款节奏待核对', content: '核对续租边界与付款节点。' },
      { _id: 'r2', report_code: 'R-02', contract_code: 'C-1002', summary: '条款可控', content: '数据与退出条款已复核。' },
    ],
  };
}

export function demoBoard() {
  const definition = demoDefinition();
  const data = demoData();
  return {
    id: DEMO_BOARD_ID, name: '季度合同复盘台', project: '法务合同', revision: 3, archived: false,
    definition, data, base: structuredClone(data), bindings: {}, evidence: [], assumptions: [], checks: [], warnings: [],
  };
}

export function demoTasks() {
  return {
    ok: true, boardId: DEMO_BOARD_ID, boardRevision: 3, archived: false, halted: false,
    tasks: [{
      id: 'task-demo-1', boardId: DEMO_BOARD_ID, project: '法务合同', templateKey: 'review_contract', roleKey: 'contract_reviewer',
      title: '审阅华东仓储续租', status: 'awaiting_review', revision: 2, provider: 'fixture', model: 'demo-1', createdAt: 1000, updatedAt: 2000,
      usageTotals: { available: true, calls: 2, unavailableCalls: 0, totals: { inputTokens: 1200, outputTokens: 300 } },
      plan: { updatedAt: 1900, items: [{ title: '读取合同', status: 'done' }, { title: '起草报告', status: 'in_progress' }] },
      runCount: 1,
      lastRun: {
        id: 'run-demo-1', attempt: 1, status: 'completed', calls: 2, stepCount: 2, baseRevision: 3,
        usage: { available: true, calls: 2, unavailableCalls: 0, totals: { inputTokens: 1200, outputTokens: 300 } },
      },
      openProposals: 1, pendingProposals: 1, uncertainProposals: 0, draftCount: 1,
    }],
    budget: {
      limits: { maxCallsPerHour: 120, maxMakerStepsPerHour: 60, maxTaskStepsPerHour: 30, maxTokensPerHour: 1000000, maxTokensPerCall: 16384, maxActiveCalls: 4 },
      used: { calls: 2, makerSteps: 1, taskSteps: 3, tokens: 1500 }, reserved: { tokens: 0 }, activeCalls: 0,
      remaining: { calls: 118, makerSteps: 59, taskSteps: 27, tokens: 998500 },
    },
  };
}

export function demoAssistantSnapshot() {
  return {
    sessionId: 'hs-demo-1', boardId: DEMO_BOARD_ID, seq: 1,
    approvalMode: 'manual', canStopTasks: false,
    cards: [{
      cardId: 'card-demo-1', kind: 'design', status: 'pending',
      title: '把合同列表改成按状态分组的看板',
      summary: '新增「按状态推进」看板并保留原表格视图，不会改动已有记录。',
      diff: ['新增视图：按状态推进（看板）', '视图分组：合同 / 报告'],
      executionSummary: {
        roles: [{ key: 'contract_reviewer', label: '合同审阅员', read: [{ tableLabel: '合同', fields: [{ label: '编号' }, { label: '状态' }] }], create: [], update: [{ tableLabel: '合同', fields: [{ label: '风险' }] }], projectRead: false, draftWrite: true, limits: { maxSteps: 12, maxToolSteps: 6, maxCalls: 24, timeoutMs: 120000, maxTokensPerRun: 50000 } }],
        tasks: [{ key: 'review_contract', label: '审阅合同并起草报告', roleLabel: '合同审阅员', allowRoot: false, inputs: [{ label: '选择合同', tableLabel: '合同', required: true, multiple: false }] }],
      },
      createdAt: 1000, updatedAt: 1100,
    }],
    trackedTasks: [{
      taskId: 'task-demo-1', boardId: DEMO_BOARD_ID, title: '审阅华东仓储续租', templateKey: 'review_contract',
      status: 'awaiting_review', pendingProposals: 1,
      pendingItems: [{
        proposalId: 'proposal-demo-1', baseRevision: 3, summary: '把 C-1001 风险等级更新为「高」并生成审阅报告',
        creates: 1, updates: 1, tables: ['contracts', 'reports'], previews: [{ field: 'risk_level', text: '中 → 高' }],
      }],
    }],
  };
}
