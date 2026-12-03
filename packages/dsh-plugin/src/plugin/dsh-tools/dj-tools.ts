import { defineTool, type ToolDefinition, type ToolResult } from '@deepseek-ai/dsh-tools';
import type { QueueTrack } from '@crossfadio/core/server/store/queue.js';
import type { CrossfadioService } from '../service.js';

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export const CROSSFADIO_TOOL_NAMES = [
  'crossfadio_now_playing',
  'crossfadio_recommend',
  'crossfadio_control',
  'crossfadio_set_directive',
  'crossfadio_get_taste_profile',
  'crossfadio_analyze_taste',
  'crossfadio_search_tracks'
] as const;

export function createCrossfadioTools(service: CrossfadioService): ToolDefinition[] {
  const nowPlayingTool = defineTool({
    name: 'crossfadio_now_playing',
    description: '查看 Crossfadio AI DJ 电台当前正在播放的曲目、待播队列、网易云账号登录状态、生效中的听歌指令以及近期串场词。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          authenticated: { type: 'boolean', required: true },
          activeNcmId: { type: 'string' },
          isPlaying: { type: 'boolean', required: true },
          segueEnabled: { type: 'boolean', required: true },
          nowPlaying: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string', required: true },
              name: { type: 'string', required: true },
              artists: { type: 'array', required: true, items: { type: 'string' } },
              coverImgUrl: { type: 'string' },
              durationMs: { type: 'integer' }
            }
          },
          upcomingQueue: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                artists: { type: 'array', required: true, items: { type: 'string' } }
              }
            }
          },
          activeDirective: { type: 'string' },
          recentSegueSay: { type: 'string' },
          message: { type: 'string', required: true }
        }
      },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
      },
      presentationMeta(_args, value) {
        return value as unknown as JsonValue;
      }
    },
    isConcurrencySafe: () => true,
    presentCall() {
      return {
        card: 'generic',
        kind: 'read',
        title: '查看电台当前播放与队列'
      };
    },
    presentResult(_args, result: ToolResult) {
      const meta = result.meta as { nowPlaying?: { name?: string; artists?: string[] }; authenticated?: boolean } | undefined;
      if (meta && meta.authenticated === false) {
        return { card: 'generic', title: '电台未登录网易云账号' };
      }
      if (meta?.nowPlaying?.name) {
        const artistText = (meta.nowPlaying.artists ?? []).join(' / ');
        return {
          card: 'generic',
          title: `正在播放：${meta.nowPlaying.name}${artistText ? ` - ${artistText}` : ''}`
        };
      }
      return { card: 'generic', title: '已读取电台播放状态' };
    },
    async execute() {
      const snap = service.getRadioSnapshot();
      if (!snap.authenticated) {
        return {
          authenticated: false,
          isPlaying: false,
          segueEnabled: snap.segueEnabled,
          upcomingQueue: [],
          message: '尚未登录网易云音乐账号，请点击左侧「AI DJ 电台」面板或右下角播放器扫码登录。'
        };
      }

      const upcoming = snap.queue.slice(snap.currentIndex + 1, snap.currentIndex + 11).map((t: QueueTrack) => ({
        id: t.ncmId,
        name: t.name ?? t.ncmId,
        artists: t.artists ?? []
      }));

      const nowPlaying = snap.nowPlaying
        ? {
            id: snap.nowPlaying.ncmId,
            name: snap.nowPlaying.name ?? snap.nowPlaying.ncmId,
            artists: snap.nowPlaying.artists ?? [],
            ...(snap.nowPlaying.coverImgUrl ? { coverImgUrl: snap.nowPlaying.coverImgUrl } : {}),
            ...(typeof snap.nowPlaying.durationMs === 'number' ? { durationMs: snap.nowPlaying.durationMs } : {})
          }
        : undefined;

      return {
        authenticated: true,
        ...(snap.session.activeNcmId ? { activeNcmId: snap.session.activeNcmId } : {}),
        isPlaying: snap.isPlaying,
        segueEnabled: snap.segueEnabled,
        ...(nowPlaying ? { nowPlaying } : {}),
        upcomingQueue: upcoming,
        ...(snap.activeDirective ? { activeDirective: snap.activeDirective.text } : {}),
        ...(snap.recentSegues[0]?.say ? { recentSegueSay: snap.recentSegues[0].say } : {}),
        message: nowPlaying
          ? `当前${snap.isPlaying ? '正在播放' : '已暂停'}《${nowPlaying.name}》(${nowPlaying.artists.join(' / ')})，后续待播 ${upcoming.length} 首。`
          : `队列共有 ${snap.queue.length} 首曲目。`
      };
    }
  });

  const recommendTool = defineTool({
    name: 'crossfadio_recommend',
    description: '根据用户点歌或氛围需求搜索网易云可播曲目，并直接立即播放（play_now）、插播下一首（queue_next）或加入队尾（append）。',
    parameters: {
      query: { type: 'string', required: true, description: '搜索词，如歌名、艺人、风格或氛围关键词' },
      mode: {
        type: 'string',
        enum: ['play_now', 'queue_next', 'append'],
        description: '入队方式：play_now 立即播放（默认），queue_next 插播到下一首，append 加入待播队尾'
      },
      count: { type: 'integer', description: '推荐/入队曲目数量（1~5，play_now 建议 1，queue_next/append 可 1~3）' },
      reason: { type: 'string', description: '选曲或氛围说明，会展示在卡片和串场上下文中' }
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          mode: { type: 'string', required: true },
          message: { type: 'string', required: true },
          reason: { type: 'string' },
          tracks: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                ncmId: { type: 'string', required: true },
                name: { type: 'string', required: true },
                artists: { type: 'array', required: true, items: { type: 'string' } },
                durationMs: { type: 'integer' },
                coverImgUrl: { type: 'string' }
              }
            }
          }
        }
      },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
      },
      presentationMeta(args, value) {
        return {
          query: args.query,
          mode: value.mode,
          reason: value.reason ?? args.reason ?? null,
          tracks: value.tracks
        } as JsonValue;
      }
    },
    presentCall(args) {
      return {
        card: 'generic',
        kind: 'search',
        title: `点播搜索：${args.query}`,
        rawInput: { mode: args.mode ?? 'play_now', count: args.count ?? 1 }
      };
    },
    presentResult(args, result: ToolResult) {
      const meta = result.meta as { tracks?: Array<{ name: string }> } | undefined;
      const count = meta?.tracks?.length ?? 0;
      return {
        card: 'generic',
        title: count > 0
          ? `已安排「${args.query}」（${count} 首）`
          : `未找到「${args.query}」可播曲目`
      };
    },
    async execute(args) {
      const mode = args.mode ?? 'play_now';
      const result = await service.recommendAndQueue({
        query: args.query,
        mode: mode === 'queue_next' || mode === 'append' ? mode : 'play_now',
        count: args.count,
        reason: args.reason
      });
      return {
        ok: result.ok,
        mode: result.mode,
        message: result.message,
        ...(args.reason ? { reason: args.reason } : {}),
        tracks: result.tracks.map((t) => ({
          ncmId: t.ncmId,
          name: t.name ?? t.ncmId,
          artists: t.artists ?? [],
          ...(typeof t.durationMs === 'number' ? { durationMs: t.durationMs } : {}),
          ...(t.coverImgUrl ? { coverImgUrl: t.coverImgUrl } : {})
        }))
      };
    }
  });

  const controlTool = defineTool({
    name: 'crossfadio_control',
    description: '控制电台播放与队列操作：播放/暂停、切下一首、移除指定曲目、清空后续队列、手动补充队列、红心/拉黑当前歌曲、开关 AI 串场词。',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: [
          'play',
          'pause',
          'next',
          'remove_from_queue',
          'clear_queue',
          'refill_queue',
          'like_current',
          'dislike_current',
          'toggle_segue'
        ],
        description: '要执行的控制动作'
      },
      trackId: { type: 'string', description: '当 action=remove_from_queue 时传入待移除曲目的 ID' },
      segueEnabled: { type: 'boolean', description: '当 action=toggle_segue 时显式指定开关（可选）' }
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          action: { type: 'string', required: true },
          message: { type: 'string', required: true },
          nowPlayingName: { type: 'string' },
          queueLength: { type: 'integer', required: true }
        }
      },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }];
      },
      presentationMeta(args, value) {
        return {
          action: args.action,
          ok: value.ok,
          message: value.message,
          nowPlayingName: value.nowPlayingName ?? null,
          queueLength: value.queueLength
        };
      }
    },
    presentCall(args) {
      return {
        card: 'generic',
        kind: 'execute',
        title: `电台控制：${args.action}`
      };
    },
    presentResult(_args, result: ToolResult) {
      const meta = result.meta as { message?: string } | undefined;
      return {
        card: 'generic',
        title: meta?.message || '已执行电台控制'
      };
    },
    async execute(args) {
      const action = args.action as Parameters<CrossfadioService['applyRadioControl']>[0];
      const res = await service.applyRadioControl(action, {
        trackId: args.trackId,
        segueEnabled: args.segueEnabled
      });
      return {
        ok: res.ok,
        action: args.action,
        message: res.message,
        ...(res.state.nowPlaying?.name ? { nowPlayingName: res.state.nowPlaying.name } : {}),
        queueLength: res.state.queue.length
      };
    }
  });

  const directiveTool = defineTool({
    name: 'crossfadio_set_directive',
    description: '设定、修改或清除当前持续一段时间的听歌主题指令（Active Directive），也可同步添加明确排除的艺人或曲目。',
    parameters: {
      directive: { type: 'string', description: '持续听歌主题/氛围/风格要求，例如“接下来一小时多放日语 city pop，不要太吵”' },
      ttlMinutes: { type: 'integer', description: '指令有效分钟数（5~720，默认 90）' },
      clear: { type: 'boolean', description: '为 true 时清除当前生效的听歌指令' },
      excludeArtists: { type: 'array', items: { type: 'string' }, description: '要明确排除的艺人名列表' },
      excludeTracks: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            title: { type: 'string', required: true },
            artist: { type: 'string' }
          }
        },
        description: '要明确排除的曲目列表'
      }
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          message: { type: 'string', required: true },
          activeDirective: { type: 'string' },
          expiresAt: { type: 'string' },
          addedExclusions: { type: 'integer', required: true }
        }
      },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }];
      },
      presentationMeta(_args, value) {
        return value as unknown as JsonValue;
      }
    },
    presentCall(args) {
      return {
        card: 'generic',
        kind: 'edit',
        title: args.clear ? '清除当前听歌指令' : `更新听歌指令：${args.directive ?? '排除规则'}`
      };
    },
    presentResult(_args, result: ToolResult) {
      const meta = result.meta as { message?: string } | undefined;
      return { card: 'generic', title: meta?.message || '已更新电台指令' };
    },
    async execute(args) {
      const res = service.setActiveDirective({
        directive: args.directive,
        ttlMinutes: args.ttlMinutes,
        clear: args.clear,
        excludeArtists: args.excludeArtists,
        excludeTracks: args.excludeTracks
      });
      return {
        ok: res.ok,
        message: res.message,
        ...(res.activeDirective?.text ? { activeDirective: res.activeDirective.text } : {}),
        ...(res.activeDirective?.expiresAt ? { expiresAt: res.activeDirective.expiresAt } : {}),
        addedExclusions: res.addedExclusions
      };
    }
  });

  const getTasteProfileTool = defineTool({
    name: 'crossfadio_get_taste_profile',
    description: '读取用户已生成的个人音乐品味档案、个人 DJ 上下文（作息/情绪/场景提示）、活跃排除规则及近期收听记录。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          authenticated: { type: 'boolean', required: true },
          tasteSummary: { type: 'string' },
          tasteUpdatedAt: { type: 'string' },
          activeDirective: { type: 'string' },
          personalContextSummary: { type: 'string' },
          exclusions: { type: 'array', required: true, items: { type: 'string' } },
          recentTracks: { type: 'array', required: true, items: { type: 'string' } },
          message: { type: 'string', required: true }
        }
      },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
      },
      presentationMeta(_args, value) {
        return value as unknown as JsonValue;
      }
    },
    isConcurrencySafe: () => true,
    presentCall() {
      return { card: 'generic', kind: 'read', title: '读取音乐品味档案' };
    },
    async execute() {
      const taste = service.getTasteSummary();
      if (!taste) {
        return {
          authenticated: false,
          exclusions: [],
          recentTracks: [],
          message: '尚未登录网易云音乐账号，请先扫码登录。'
        };
      }
      return {
        authenticated: true,
        ...(taste.tasteProfile?.summary ? { tasteSummary: taste.tasteProfile.summary } : {}),
        ...(taste.tasteUpdatedAt ? { tasteUpdatedAt: taste.tasteUpdatedAt } : {}),
        ...(taste.activeDirective?.text ? { activeDirective: taste.activeDirective.text } : {}),
        ...(taste.personalContext?.summary ? { personalContextSummary: taste.personalContext.summary } : {}),
        exclusions: taste.exclusions.map((e) => `${e.entityType}:${e.displayName}`),
        recentTracks: taste.recentEpisodes.slice(0, 10).map((ep) => `${ep.track.name} (${ep.outcome ?? 'playing'})`),
        message: taste.tasteProfile?.summary
          ? '已读取个人品味档案与近期收听信号。'
          : '暂无已生成的品味档案，可调用 crossfadio_analyze_taste 基于红心歌单生成。'
      };
    }
  });

  const analyzeTasteTool = defineTool({
    name: 'crossfadio_analyze_taste',
    description: '基于用户当前的网易云红心歌单重新分析并生成“# 我的音乐口味”深度品味档案（耗时可能数秒）。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          summary: { type: 'string' },
          message: { type: 'string', required: true }
        }
      },
      render(_args, value) {
        return [{ type: 'text', text: value.summary ? `${value.message}\n\n${value.summary}` : value.message }];
      },
      presentationMeta(_args, value) {
        return value as unknown as JsonValue;
      }
    },
    presentCall() {
      return { card: 'generic', kind: 'execute', title: '正在深度分析红心音乐品味' };
    },
    presentResult(_args, result: ToolResult) {
      const meta = result.meta as { ok?: boolean } | undefined;
      return {
        card: 'generic',
        title: meta?.ok ? '音乐品味分析完成' : '品味分析未能生成结果'
      };
    },
    async execute() {
      const res = await service.runTasteAnalysis();
      return {
        ok: res.ok,
        ...(res.summary ? { summary: res.summary } : {}),
        message: res.message
      };
    }
  });

  const searchTracksTool = defineTool({
    name: 'crossfadio_search_tracks',
    description: '仅搜索网易云音乐曲目并检查版权/试听可播性，不立即修改当前播放队列。',
    parameters: {
      query: { type: 'string', required: true, description: '歌曲、艺人或风格关键词' },
      limit: { type: 'integer', description: '返回数量上限（1~20，默认 8）' }
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          tracks: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                artist: { type: 'string', required: true },
                durationMs: { type: 'integer', required: true },
                eligible: { type: 'boolean', required: true },
                reason: { type: 'string' }
              }
            }
          }
        }
      },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
      },
      presentationMeta(args, value) {
        return { query: args.query, tracks: value.tracks } as JsonValue;
      }
    },
    isConcurrencySafe: () => true,
    presentCall(args) {
      return { card: 'generic', kind: 'search', title: `搜索网易云曲目：${args.query}` };
    },
    async execute(args) {
      const tracks = await service.searchPlayableTracks(args.query, args.limit ?? 8);
      return {
        tracks: tracks.map((t) => ({
          id: t.id,
          name: t.name,
          artist: t.artist,
          durationMs: t.durationMs,
          eligible: t.eligible,
          ...(t.reason ? { reason: t.reason } : {})
        }))
      };
    }
  });

  return [
    nowPlayingTool,
    recommendTool,
    controlTool,
    directiveTool,
    getTasteProfileTool,
    analyzeTasteTool,
    searchTracksTool
  ];
}
