import { describe, expect, it } from 'vitest'

import { parseNewSoloCommand } from './lark-commands.js'

describe('parseNewSoloCommand', () => {
  it('matches /new-solo with an alias + label', () => {
    expect(parseNewSoloCommand('/new-solo webapp 修登录bug', { inThread: true })).toEqual({
      rest: 'webapp 修登录bug',
    })
  })

  it('keeps /new as an equivalent alias', () => {
    for (const inThread of [true, false]) {
      expect(parseNewSoloCommand('/new webapp', { inThread })).toEqual({ rest: 'webapp' })
      expect(parseNewSoloCommand('/new-solo webapp', { inThread })).toEqual({ rest: 'webapp' })
    }
  })

  it('returns an empty rest with no argument (→ alias listing)', () => {
    expect(parseNewSoloCommand('/new-solo', { inThread: true })).toEqual({ rest: '' })
    expect(parseNewSoloCommand('  /new  ', { inThread: false })).toEqual({ rest: '' })
  })

  it('accepts /new-tmux <path> in a thread only — the DM chain has its own branch', () => {
    expect(parseNewSoloCommand('/new-tmux /a/b 标题', { inThread: true })).toEqual({
      rest: '/a/b 标题',
    })
    expect(parseNewSoloCommand('/new-tmux /a/b 标题', { inThread: false })).toBeNull()
  })

  it('does not fire on a sentence that merely mentions the command', () => {
    expect(parseNewSoloCommand('顺便 /new webapp 一下', { inThread: true })).toBeNull()
    expect(parseNewSoloCommand('看看 /new-solo 怎么用', { inThread: true })).toBeNull()
  })

  it('does not fire on lookalike words', () => {
    for (const s of ['/newfoo', '/new-solox', '/news webapp', '/new_solo webapp']) {
      expect(parseNewSoloCommand(s, { inThread: true })).toBeNull()
    }
  })

  it('leaves /clear alone so it still reaches the REPL', () => {
    expect(parseNewSoloCommand('/clear', { inThread: true })).toBeNull()
  })
})

const { buildImagePrompt, extractText } = await import('./ws-main.js')

describe('飞书图文消息', () => {
  it('保留同一条 post 中的图片与文字，组成一条 agent 输入', () => {
    const content = [[{ tag: 'img', image_key: 'img_example', width: 890, height: 1050 }],
      [{ tag: 'text', text: '请结合截图精简文字', style: [] }]]
    const extracted = extractText({ message_type: 'post', content: JSON.stringify({ title: '', content, content_v2: content }) })
    expect(extracted).toEqual({ text: '请结合截图精简文字', imageKeys: ['img_example'] })
    expect(buildImagePrompt(['/imgs/example.jpg'], extracted.text)).toBe('@/imgs/example.jpg 请结合截图精简文字')
  })

  it('保留多张图片与正文的顺序', () => {
    const extracted = extractText({ message_type: 'post', content: JSON.stringify({ content: [
      [{ tag: 'text', text: '比较两张图' }],
      [{ tag: 'img', image_key: 'first' }, { tag: 'img', image_key: 'second' }],
      [{ tag: 'text', text: '只回答差异' }],
    ] }) })
    expect(extracted).toEqual({ text: '比较两张图\n只回答差异', imageKeys: ['first', 'second'] })
  })
})

describe('buildImagePrompt', () => {
  it('纯图片时末尾留空格,否则 @ 补全菜单吞掉 Enter', () => {
    const out = buildImagePrompt(['/imgs/a.jpg'], '')
    expect(out).toBe('@/imgs/a.jpg ')
    expect(out.endsWith(' ')).toBe(true)
  })

  it('多图无正文时同样留尾空格', () => {
    expect(buildImagePrompt(['/imgs/a.jpg', '/imgs/b.jpg'], '')).toBe('@/imgs/a.jpg @/imgs/b.jpg ')
  })

  it('带正文时正文在后,不需要补空格', () => {
    expect(buildImagePrompt(['/imgs/a.jpg'], '看看这个')).toBe('@/imgs/a.jpg 看看这个')
  })

  it('只有空白正文按无正文处理', () => {
    expect(buildImagePrompt(['/imgs/a.jpg'], '   ')).toBe('@/imgs/a.jpg ')
  })

  it('无图片时原样返回,不加尾空格', () => {
    expect(buildImagePrompt([], '纯文本')).toBe('纯文本')
  })
})
