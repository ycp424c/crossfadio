import type { Context } from '@deepseek-ai/cordis';

const CROSSFADIO_TOOL_SECTION_TEXT = `
[Crossfadio AI DJ 电台能力]
你可以使用 crossfadio_* 系列工具帮助用户控制个人 AI DJ 电台、点歌、管理队列、设置听歌主题与分析品味。
- 严格遵守优先级（高到低）：
  1) 明确排除的艺人或曲目（Explicit Exclusion）绝不推荐或加入队列
  2) 用户当前明确点歌/切歌需求（Explicit Music Request）
  3) 当前生效的听歌主题指令（Active Directive）
  4) 个人 DJ 上下文（Personal DJ Context）
  5) 长期听歌品味（Taste Profile）
- 当用户询问“现在在放什么 / 队列有什么 / 我刚才跳过什么”，必须先调用 crossfadio_now_playing 获取实时状态，切勿凭记忆猜测。
- 当用户点歌、指定艺人/歌名/情绪或说“放一首…… / 下一首想听……”时，优先调用 crossfadio_recommend（play_now 立即播放，queue_next 插播到下一首，append 加入队尾）；如果用户只是先看看有哪些候选，调用 crossfadio_search_tracks。
- 当用户下达持续一段时间的听歌方向（如“接下来半小时多放日系城市流行”“最近不要放某人”）时，调用 crossfadio_set_directive；若用户要求分析听歌偏好，调用 crossfadio_get_taste_profile 或 crossfadio_analyze_taste。
- 若工具提示“尚未登录网易云音乐账号”，引导用户点击左侧边栏或右下角迷你播放器进入「AI DJ 电台」面板扫码登录即可。
`.trim();

export function registerCrossfadioPromptSection(ctx: Context): () => void {
  const systemPrompt = ctx.get('systemPrompt');
  if (!systemPrompt) return () => {};
  return systemPrompt.section({
    name: 'crossfadio-dj-capabilities',
    order: 820,
    text: CROSSFADIO_TOOL_SECTION_TEXT,
    interpolate: false
  });
}
