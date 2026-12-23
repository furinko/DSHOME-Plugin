export const LIMITS = Object.freeze({
  file:8*1024*1024, readBytes:128*1024*1024, result:64*1024, disclosure:1024*1024,
  entries:12000, depth:24, files:4000, calls:160, receipts:512,
  sheets:32, rows:20000, columns:128, cells:250000, text:16384, mappedBytes:16*1024*1024,
});
const messages = {
  INVALID:'查询参数或字段映射不合法。', ROOT:'请选择已存在的本机项目目录，不支持根盘、共享路径或链接。',
  DENIED:'只可读取授权目录内允许的相对路径，不支持链接或敏感文件。',
  CONTENT:'资料涉及敏感信息或本机目录，已拒绝读取。', REVOKED:'本次读取授权已失效。',
  FILE:'文件不可用、类型不支持或超过单文件上限。', ENCODING:'需要 UTF-8 文本。',
  LIMIT:'已达到项目调查或数据容量限制，请缩小范围或减少字段与页大小。',
  EMPTY:'已超出可读取的行范围。', STALE:'调查期间来源发生变化，请重新读取后比较。',
  RECEIPT:'取数依据无效，请在本次任务中重新检查对应来源。',
  TABLE:'需要矩形数据及唯一、非空的表头，JSON 请使用扁平记录。',
  SHEET:'请检查工作表名称和字段，多个工作表必须指定名称。',
  XLSX:'工作簿不支持、含不安全内容或超出解析限制。',
  DATA_TYPE:'列转换失败，请检查原值及字段类型。',
};
class SourceError extends Error {
  constructor(code) { super(messages[code]); this.code = code; this.publicMessage = this.message; }
}
export function fail(code) { throw new SourceError(code); }
export async function guard(operation) {
  try { return await operation(); } catch (error) {
    if (error instanceof SourceError) throw error;
    // Never disclose fs/platform errors or parser input fragments to the caller.
    fail('FILE');
  }
}
export function check(ok, code = 'INVALID') { if (!ok) fail(code); }
export function plain(value) {
  return !!value && typeof value === 'object' && [null,Object.prototype].includes(Object.getPrototypeOf(value));
}
export function shape(value, keys) {
  check(plain(value) && Object.keys(value).every(key => keys.includes(key)));
}
export function integer(value, min, max) {
  check(Number.isSafeInteger(value) && value >= min && value <= max);
  return value;
}
export function string(value, max) {
  check(typeof value === 'string' && value.length <= max && value.trim() && !/[\u0000-\u001f]/u.test(value));
  return value;
}
