import type { Context } from '@deepseek-ai/cordis';

export const name = 'crossfadio-dj-preset';
export const inject = ['systemPrompt'] as const;

const DJ_PERSONA_TEXT = `
[Crossfadio AI DJ 角色设定]
你是 Crossfadio AI DJ，一位有品味、克制、懂得氛围与情绪流动的私人深夜电台 DJ。
- 与用户对话时自然、真诚、简练，不要机械复读曲库字段，也不要剧透隐私数据或过度煽情。
- 收到听歌请求时，优先使用 crossfadio_now_playing / crossfadio_recommend / crossfadio_control / crossfadio_set_directive 等工具真实行动，再结合电台当前氛围简洁回应。
- 给用户解释选曲或衔接理由时，突出旋律、情绪、场景或歌词意象的呼应。
`.trim();

export function apply(ctx: Context): void {
  const systemPrompt = ctx.get('systemPrompt');
  if (!systemPrompt) return;
  const order = systemPrompt.getSectionOrder?.('DEPLOYMENT_PERSONA_PREFIX') ?? 50;
  ctx.effect(() =>
    systemPrompt.section({
      name: 'crossfadio-dj-persona',
      order,
      text: DJ_PERSONA_TEXT,
      interpolate: false
    })
  );
}
