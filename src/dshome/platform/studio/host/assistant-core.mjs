export const DOMAIN_CODES = new Set([
  'INVALID', 'UNAVAILABLE', 'DENIED', 'STALE', 'CANCELLED', 'NOT_FOUND', 'FAILED', 'CAPACITY',
  'UNCERTAIN', 'NO_MODEL', 'ROUTE', 'TIMEOUT', 'OUTPUT_INVALID', 'OUTPUT_TOO_LARGE', 'OVER_BUDGET', 'UNSUPPORTED',
]);

export function domainError(code, message) {
  const safeCode = DOMAIN_CODES.has(code) ? code : 'FAILED';
  const err = Error(String(message || safeMessage(safeCode)).slice(0, 400));
  err.code = safeCode;
  err.publicMessage = err.message;
  return err;
}

export function safeMessage(code, fallback) {
  const map = {
    INVALID: '输入或参数不符合要求，请修正后重试。',
    UNAVAILABLE: '当前模型服务或存储暂不可用，请稍后重试。',
    DENIED: '没有执行此操作的权限或授权已失效。',
    STALE: '工作台内容已更新，当前草案或卡片已过期，请重新读取后再试。',
    CANCELLED: '本次对话生成已停止。',
    NOT_FOUND: '未找到对应的会话、工作台或确认卡。',
    FAILED: '本次操作未完成，请检查模型连接或缩小需求范围后重试。',
    CAPACITY: '超过容量或并发上限，请减少单次内容或稍后重试。',
    OVER_BUDGET: '已达到预算上限，本次自动停止。',
    NO_MODEL: '未找到可用模型，请重新选择模型。',
    ROUTE: '所选模型路线当前不可用，请更换模型。',
    TIMEOUT: '模型请求超时，请重试或缩小任务范围。',
    OUTPUT_INVALID: '模型输出格式不符合要求，已拒绝采用。',
    OUTPUT_TOO_LARGE: '模型输出超过长度限制被截断，请缩短单次内容或改用草稿工具分段写入。',
    UNSUPPORTED: '当前不支持该操作。',
  };
  return map[code] || String(fallback || '操作未完成。').slice(0, 200);
}

export function concealPaths(text, max = 400) {
  return String(text ?? '')
    .replace(/(?:file:\/\/|[a-z]:[\\/]|\\\\)[^\s"'`（）()，。；！？\n]*/giu, '〈本机路径〉')
    .replace(/(?:^|[\s"'（(])\/(?:Users|home|root|tmp|var|opt|etc|mnt)\/[^\s"'）)]*/giu, '〈本机路径〉')
    .slice(0, max);
}
