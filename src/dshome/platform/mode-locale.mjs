const words = {
  ModeFailed: ['切换失败，请重试。', 'Could not switch views. Try again.'],
  Brand: ['DSHOME', 'DSHOME'], StudioName: ['鲸鱼工作台', 'Whale Desk'],
  Chat: ['聊天', 'Chat'], Desk: ['工作台', 'Desk'],
  ModeLabel: ['模式：聊天／工作台', 'Mode: Chat / Desk'],
  ModeChatNext: ['当前模式：聊天。按一下切换到鲸鱼工作台。', 'Current mode: Chat. Press to switch to Whale Desk.'],
  ModeDeskNext: ['当前模式：鲸鱼工作台。按一下切换到聊天。', 'Current mode: Whale Desk. Press to switch to Chat.'],
}

const dictionary = index => Object.fromEntries(Object.entries(words).map(([key, pair]) => [`whale${key}`, pair[index]]))
export const modeZh = dictionary(0)
export const modeEn = dictionary(1)
export const translator = t => key => {
  const name = `whale${key}`
  const fallback = modeZh[name] ?? key
  const value = t?.(name, fallback)
  return !value || value === name ? fallback : value
}
