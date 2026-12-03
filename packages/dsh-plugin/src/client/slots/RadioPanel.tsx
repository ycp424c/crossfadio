import React, { useEffect, useState } from 'react';
import {
  Disc3,
  Heart,
  LogOut,
  MessageSquare,
  Mic,
  MicOff,
  Pause,
  Play,
  Plus,
  QrCode,
  Radio,
  RefreshCw,
  Search,
  Settings,
  SkipForward,
  Sparkles,
  ThumbsDown,
  Trash2,
  UserCheck,
  Volume2,
  VolumeX,
  X
} from 'lucide-react';
import { QWEN3_TTS_VOICES, TENCENT_TTS_VOICES } from '@crossfadio/core/shared/tts.js';
import { crossfadioApi, type QueueTrackDto, type SearchTrackDto } from '../api';
import { useCrossfadioRadioStore } from '../store/radio-store';

export type RadioPanelProps = {
  onBackToChat?: () => void;
};

export function RadioPanel({ onBackToChat }: RadioPanelProps) {
  const authenticated = useCrossfadioRadioStore((s) => s.authenticated);
  const session = useCrossfadioRadioStore((s) => s.session);
  const nowPlaying = useCrossfadioRadioStore((s) => s.nowPlaying);
  const queue = useCrossfadioRadioStore((s) => s.queue);
  const currentIndex = useCrossfadioRadioStore((s) => s.currentIndex);
  const isPlaying = useCrossfadioRadioStore((s) => s.isPlaying);
  const positionSec = useCrossfadioRadioStore((s) => s.positionSec);
  const durationSec = useCrossfadioRadioStore((s) => s.durationSec);
  const volume = useCrossfadioRadioStore((s) => s.volume);
  const muted = useCrossfadioRadioStore((s) => s.muted);
  const segueEnabled = useCrossfadioRadioStore((s) => s.segueEnabled);
  const activeSegue = useCrossfadioRadioStore((s) => s.activeSegue);
  const syncedLyrics = useCrossfadioRadioStore((s) => s.syncedLyrics);
  const activeLyricIndex = useCrossfadioRadioStore((s) => s.activeLyricIndex);
  const activeDirective = useCrossfadioRadioStore((s) => s.activeDirective);
  const tasteSummary = useCrossfadioRadioStore((s) => s.tasteSummary);
  const settings = useCrossfadioRadioStore((s) => s.settings);
  const djBusy = useCrossfadioRadioStore((s) => s.djBusy);
  const djProgressText = useCrossfadioRadioStore((s) => s.djProgressText);
  const errorMessage = useCrossfadioRadioStore((s) => s.errorMessage);
  const likedIds = useCrossfadioRadioStore((s) => s.likedIds);

  const playTrack = useCrossfadioRadioStore((s) => s.playTrack);
  const togglePlayPause = useCrossfadioRadioStore((s) => s.togglePlayPause);
  const playNext = useCrossfadioRadioStore((s) => s.playNext);
  const seekTo = useCrossfadioRadioStore((s) => s.seekTo);
  const setVolume = useCrossfadioRadioStore((s) => s.setVolume);
  const toggleMute = useCrossfadioRadioStore((s) => s.toggleMute);
  const toggleLikeCurrent = useCrossfadioRadioStore((s) => s.toggleLikeCurrent);
  const dislikeCurrent = useCrossfadioRadioStore((s) => s.dislikeCurrent);
  const toggleSegueEnabled = useCrossfadioRadioStore((s) => s.toggleSegueEnabled);
  const refillQueue = useCrossfadioRadioStore((s) => s.refillQueue);
  const removeFromQueue = useCrossfadioRadioStore((s) => s.removeFromQueue);
  const clearQueue = useCrossfadioRadioStore((s) => s.clearQueue);
  const setDirective = useCrossfadioRadioStore((s) => s.setDirective);
  const clearDirective = useCrossfadioRadioStore((s) => s.clearDirective);
  const refreshTaste = useCrossfadioRadioStore((s) => s.refreshTaste);
  const runTasteAnalysis = useCrossfadioRadioStore((s) => s.runTasteAnalysis);
  const refreshSettings = useCrossfadioRadioStore((s) => s.refreshSettings);
  const updateSettings = useCrossfadioRadioStore((s) => s.updateSettings);
  const switchAccount = useCrossfadioRadioStore((s) => s.switchAccount);
  const logoutAccount = useCrossfadioRadioStore((s) => s.logoutAccount);
  const refreshState = useCrossfadioRadioStore((s) => s.refreshState);
  const clearError = useCrossfadioRadioStore((s) => s.clearError);

  const [rightTab, setRightTab] = useState<'queue' | 'taste'>('queue');
  const [directiveInput, setDirectiveInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchTrackDto[]>([]);
  const [searching, setSearching] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  // QR login state
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [qrKey, setQrKey] = useState<string | null>(null);
  const [qrImg, setQrImg] = useState<string | null>(null);
  const [qrStatusText, setQrStatusText] = useState<string>('正在获取二维码…');

  useEffect(() => {
    if (authenticated) {
      void refreshTaste();
      void refreshSettings();
    }
  }, [authenticated, refreshTaste, refreshSettings]);

  useEffect(() => {
    if (!showSettings) return;
    const onKeyDown = (evt: KeyboardEvent): void => {
      if (evt.key === 'Escape') {
        setShowSettings(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showSettings]);

  // Poll QR status while modal open
  useEffect(() => {
    if (!qrModalOpen || !qrKey) return;
    const timer = setInterval(() => {
      void crossfadioApi.checkQrStatus(qrKey).then((res) => {
        setQrStatusText(res.message);
        if (res.hasCookie) {
          setQrModalOpen(false);
          setQrKey(null);
          void refreshState();
        }
      }).catch(() => {});
    }, 2_200);
    return () => clearInterval(timer);
  }, [qrModalOpen, qrKey, refreshState]);

  const openQrLogin = async (): Promise<void> => {
    setQrModalOpen(true);
    setQrImg(null);
    setQrStatusText('正在生成网易云二维码…');
    try {
      const qr = await crossfadioApi.createQr();
      setQrKey(qr.key);
      setQrImg(qr.qrimg);
      setQrStatusText('请使用网易云音乐 App 扫码登录');
    } catch (err) {
      setQrStatusText(err instanceof Error ? err.message : '生成二维码失败（请确认本地 NeteaseCloudMusicApi 服务已就绪）');
    }
  };

  const handleSearch = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    try {
      const res = await crossfadioApi.searchTracks(searchQuery.trim(), 10);
      setSearchResults(res.tracks);
    } finally {
      setSearching(false);
    }
  };

  const handleBackToChat = (): void => {
    onBackToChat?.();
  };

  const activeProfileNickname = typeof session?.profile?.nickname === 'string'
    ? session.profile.nickname
    : session?.activeNcmId ?? null;

  const liked = nowPlaying ? Boolean(likedIds[nowPlaying.ncmId]) : false;

  return (
    <div style={panelRootStyle}>
      {/* Top Bar */}
      <header style={headerStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Radio size={18} color="var(--dsw-alias-brand-primary, #4d6bfe)" />
          <span style={{ fontWeight: 700, fontSize: 15 }}>Crossfadio AI DJ 电台</span>
          <button type="button" onClick={handleBackToChat} style={ghostBtnStyle}>
            <MessageSquare size={14} /> 回到对话
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {session && session.accounts.length > 1 && (
            <select
              aria-label="切换本地网易云账号"
              value={session.activeNcmId ?? ''}
              onChange={(e) => {
                if (e.target.value) void switchAccount(e.target.value);
              }}
              style={selectStyle}
            >
              {session.accounts.map((acc) => (
                <option key={acc.ncmId} value={acc.ncmId}>
                  {acc.nickname || acc.ncmId}
                </option>
              ))}
            </select>
          )}

          {authenticated && activeProfileNickname ? (
            <span style={accountBadgeStyle}>
              <UserCheck size={13} /> {activeProfileNickname}
            </span>
          ) : null}

          <button type="button" onClick={() => void openQrLogin()} style={ghostBtnStyle}>
            <QrCode size={14} /> {authenticated ? '扫码添加/切号' : '网易云扫码登录'}
          </button>

          {authenticated && (
            <>
              <button
                type="button"
                onClick={() => void toggleSegueEnabled()}
                style={{
                  ...ghostBtnStyle,
                  color: segueEnabled ? 'var(--dsw-alias-brand-primary, #6b8afd)' : 'var(--dsw-alias-text-secondary, #9aa0a8)'
                }}
                title="开关 AI DJ 串场词"
              >
                {segueEnabled ? <Mic size={14} /> : <MicOff size={14} />}
                {segueEnabled ? '串场开启' : '串场关闭'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowSettings(true);
                  void refreshSettings();
                }}
                style={ghostBtnStyle}
              >
                <Settings size={14} /> 设置
              </button>
              <button
                type="button"
                onClick={() => void logoutAccount()}
                style={ghostBtnStyle}
                title="退出当前网易云账号"
              >
                <LogOut size={14} />
              </button>
            </>
          )}
        </div>
      </header>

      {errorMessage && (
        <div style={errorBannerStyle}>
          <span>{errorMessage}</span>
          <button type="button" onClick={clearError} style={ghostBtnStyle}>关闭</button>
        </div>
      )}

      {!authenticated ? (
        <div style={emptyLoginBoxStyle}>
          <QrCode size={42} color="var(--dsw-alias-brand-primary, #6b8afd)" />
          <h2 style={{ margin: '12px 0 6px', fontSize: 18 }}>连接你的网易云音乐账号</h2>
          <p style={{ margin: '0 0 16px', fontSize: 13, color: 'var(--dsw-alias-text-secondary, #9aa0a8)', maxWidth: 420 }}>
            本插件运行在本地单用户模式，所有大模型选歌、点播与对话能力直接由 DeepSeek Harness (DSH) 驱动。只需扫码登录即可开始收听。
          </p>
          <button type="button" onClick={() => void openQrLogin()} style={primaryBtnStyle}>
            <QrCode size={15} /> 立即扫码登录
          </button>
        </div>
      ) : (
        <div style={mainGridStyle}>
          {/* Left Column: Deck & Directive */}
          <section style={deckColumnStyle}>
            <div style={deckCardStyle}>
              <div style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
                {nowPlaying?.coverImgUrl ? (
                  <img
                    src={nowPlaying.coverImgUrl}
                    alt={nowPlaying.name ?? 'cover'}
                    style={{ width: 96, height: 96, borderRadius: 12, objectFit: 'cover', flexShrink: 0 }}
                  />
                ) : (
                  <div style={largeCoverFallbackStyle}>
                    <Disc3 size={34} />
                  </div>
                )}

                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 4 }}>
                    {nowPlaying?.name || '暂无正在播放的曲目'}
                  </div>
                  <div style={{ fontSize: 13, color: 'var(--dsw-alias-text-secondary, #9aa0a8)', marginBottom: 10 }}>
                    {nowPlaying?.artists?.join(' / ') || '点击右侧“AI 补歌”或在对话里直接点歌'}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <button type="button" onClick={() => void togglePlayPause()} style={primaryBtnStyle}>
                      {isPlaying ? <Pause size={15} /> : <Play size={15} />}
                      {isPlaying ? '暂停' : '播放'}
                    </button>
                    <button type="button" onClick={() => void playNext('skip')} style={ghostBtnStyle}>
                      <SkipForward size={15} /> 下一首
                    </button>
                    <button type="button" onClick={() => void toggleLikeCurrent()} style={ghostBtnStyle}>
                      <Heart size={15} fill={liked ? '#ef4444' : 'none'} color={liked ? '#ef4444' : 'currentColor'} />
                      {liked ? '已红心' : '红心'}
                    </button>
                    <button type="button" onClick={() => void dislikeCurrent()} style={ghostBtnStyle} title="不喜欢并切歌">
                      <ThumbsDown size={15} /> 排除
                    </button>
                  </div>
                </div>
              </div>

              {/* Progress & Volume */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 14 }}>
                <span style={timeLabelStyle}>{formatTime(positionSec)}</span>
                <input
                  type="range"
                  min={0}
                  max={Math.max(1, durationSec)}
                  value={Math.min(positionSec, Math.max(1, durationSec))}
                  onChange={(e) => seekTo(Number(e.target.value))}
                  style={{ flex: 1 }}
                />
                <span style={timeLabelStyle}>{formatTime(durationSec)}</span>
                <button type="button" onClick={toggleMute} style={ghostBtnStyle}>
                  {muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={muted ? 0 : volume}
                  onChange={(e) => setVolume(Number(e.target.value))}
                  style={{ width: 72 }}
                />
              </div>

              {/* Live Segue & Lyrics */}
              {activeSegue?.say && (
                <div style={segueBannerStyle}>
                  <strong>AI DJ 串场：</strong>
                  <span>{activeSegue.say}</span>
                </div>
              )}

              {syncedLyrics.length > 0 && (
                <div style={lyricBoxStyle}>
                  {[-1, 0, 1].map((offset) => {
                    const idx = activeLyricIndex + offset;
                    const line = idx >= 0 ? syncedLyrics[idx] : undefined;
                    if (!line) return null;
                    return (
                      <div
                        key={`${idx}-${line.timeSec}`}
                        style={{
                          fontSize: offset === 0 ? 13 : 12,
                          fontWeight: offset === 0 ? 600 : 400,
                          color: offset === 0
                            ? 'var(--dsw-alias-text-primary, inherit)'
                            : 'var(--dsw-alias-text-secondary, #8d94a0)'
                        }}
                      >
                        {line.text}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Active Directive Box */}
            <div style={deckCardStyle}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <span style={{ fontWeight: 600, fontSize: 13 }}>当前听歌主题指令 (Active Directive)</span>
                {activeDirective && (
                  <button type="button" onClick={() => void clearDirective()} style={ghostBtnStyle}>
                    清除指令
                  </button>
                )}
              </div>
              {activeDirective ? (
                <div style={{ fontSize: 13, marginBottom: 8, color: 'var(--dsw-alias-brand-primary, #6b8afd)' }}>
                  生效中：{activeDirective.text}
                </div>
              ) : (
                <div style={{ fontSize: 12, marginBottom: 8, color: 'var(--dsw-alias-text-secondary, #9aa0a8)' }}>
                  暂无持续指令（你也可以直接在 DSH 对话中告诉 AI DJ 你现在想听什么）
                </div>
              )}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!directiveInput.trim()) return;
                  void setDirective(directiveInput.trim()).then(() => setDirectiveInput(''));
                }}
                style={{ display: 'flex', gap: 8 }}
              >
                <input
                  type="text"
                  placeholder="例如：接下来一小时多放日语 city pop，不要太吵"
                  value={directiveInput}
                  onChange={(e) => setDirectiveInput(e.target.value)}
                  style={{ ...inputStyle, flex: 1 }}
                />
                <button type="submit" style={primaryBtnStyle}>设定</button>
              </form>
            </div>
          </section>

          {/* Right Column: Queue / Search / Taste */}
          <section style={deckColumnStyle}>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                onClick={() => setRightTab('queue')}
                style={rightTab === 'queue' ? primaryBtnStyle : ghostBtnStyle}
              >
                待播队列 ({queue.length})
              </button>
              <button
                type="button"
                onClick={() => setRightTab('taste')}
                style={rightTab === 'taste' ? primaryBtnStyle : ghostBtnStyle}
              >
                品味档案
              </button>
            </div>

            {rightTab === 'queue' ? (
              <div style={deckCardStyle}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                  <button
                    type="button"
                    disabled={djBusy}
                    onClick={() => void refillQueue()}
                    style={primaryBtnStyle}
                  >
                    <Sparkles size={14} /> {djBusy ? (djProgressText || 'AI 选歌中…') : 'AI 智能补歌'}
                  </button>
                  <button type="button" onClick={() => void clearQueue()} style={ghostBtnStyle}>
                    清空后续队列
                  </button>
                </div>

                <form onSubmit={(e) => void handleSearch(e)} style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
                  <input
                    type="text"
                    placeholder="搜索网易云曲目加入电台…"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    style={{ ...inputStyle, flex: 1 }}
                  />
                  <button type="submit" disabled={searching} style={ghostBtnStyle}>
                    <Search size={14} /> {searching ? '搜索中' : '搜索'}
                  </button>
                </form>

                {searchResults.length > 0 && (
                  <div style={{ marginBottom: 12, paddingBottom: 10, borderBottom: '1px solid var(--dsw-alias-border-subtle, rgba(255,255,255,0.1))' }}>
                    <div style={{ fontSize: 11, color: 'var(--dsw-alias-text-secondary, #9aa0a8)', marginBottom: 6 }}>
                      搜索结果（点击立即播放或插播）
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 180, overflowY: 'auto' }}>
                      {searchResults.map((hit) => (
                        <div key={hit.id} style={queueRowStyle}>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontSize: 12, fontWeight: 500 }}>{hit.name}</div>
                            <div style={{ fontSize: 11, color: 'var(--dsw-alias-text-secondary, #9aa0a8)' }}>
                              {hit.artist} {!hit.eligible ? `(${hit.reason ?? '不可播'})` : ''}
                            </div>
                          </div>
                          {hit.eligible && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  const qt: QueueTrackDto = {
                                    ncmId: hit.id,
                                    name: hit.name,
                                    artists: hit.artists,
                                    durationMs: hit.durationMs,
                                    coverImgUrl: hit.coverImgUrl
                                  };
                                  void playTrack(qt);
                                }}
                                style={ghostBtnStyle}
                              >
                                <Play size={12} />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const qt: QueueTrackDto = {
                                    ncmId: hit.id,
                                    name: hit.name,
                                    artists: hit.artists,
                                    durationMs: hit.durationMs,
                                    coverImgUrl: hit.coverImgUrl
                                  };
                                  void crossfadioApi.appendQueue([qt], 'after_current').then(() => refreshState());
                                }}
                                style={ghostBtnStyle}
                              >
                                <Plus size={12} />
                              </button>
                            </>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 320, overflowY: 'auto' }}>
                  {queue.length === 0 ? (
                    <div style={{ fontSize: 12, color: 'var(--dsw-alias-text-secondary, #9aa0a8)', padding: '16px 0' }}>
                      队列为空，点击「AI 智能补歌」或直接在对话里点歌。
                    </div>
                  ) : (() => {
                    const activeQueueIndex = (() => {
                      if (nowPlaying?.ncmId) {
                        if (queue[currentIndex]?.ncmId === nowPlaying.ncmId) return currentIndex;
                        const matched = queue.findIndex((t) => t.ncmId === nowPlaying.ncmId);
                        if (matched >= 0) return matched;
                      }
                      return currentIndex;
                    })();

                    return queue.map((track, idx) => {
                      const isCurrent = idx === activeQueueIndex;
                      const isPlayed = idx < activeQueueIndex;
                      return (
                        <div
                          key={`${track.ncmId}-${idx}`}
                          style={{
                            ...queueRowStyle,
                            opacity: isPlayed ? 0.55 : 1,
                            background: isCurrent
                              ? 'var(--dsw-alias-bg-selected, rgba(77, 107, 254, 0.16))'
                              : 'var(--dsw-alias-bg-elevated, rgba(255,255,255,0.03))'
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => void playTrack(track, idx)}
                            style={{
                              border: 'none',
                              background: 'transparent',
                              color: 'inherit',
                              textAlign: 'left',
                              flex: 1,
                              minWidth: 0,
                              cursor: 'pointer',
                              padding: 0
                            }}
                          >
                            <div style={{ fontSize: 13, fontWeight: isCurrent ? 700 : 500 }}>
                              {isCurrent ? '▶ ' : isPlayed ? '已播 · ' : `${idx + 1}. `}
                              {track.name || track.ncmId}
                            </div>
                            <div style={{ fontSize: 11, color: 'var(--dsw-alias-text-secondary, #9aa0a8)' }}>
                              {(track.artists ?? []).join(' / ')}
                            </div>
                          </button>
                          <button
                            type="button"
                            onClick={() => void removeFromQueue(track.ncmId)}
                            title="移除"
                            style={ghostBtnStyle}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      );
                    });
                  })()}
                </div>
              </div>
            ) : (
              <div style={deckCardStyle}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                  <span style={{ fontWeight: 600, fontSize: 14 }}>个人音乐品味档案</span>
                  <button type="button" disabled={djBusy} onClick={() => void runTasteAnalysis()} style={primaryBtnStyle}>
                    <RefreshCw size={13} /> {djBusy ? '分析中…' : '重新分析红心歌单'}
                  </button>
                </div>
                <div style={{ fontSize: 13, lineHeight: 1.6, whiteSpace: 'pre-wrap', maxHeight: 380, overflowY: 'auto' }}>
                  {tasteSummary || '尚未生成个人品味档案，点击上方按钮即可基于你的红心歌单由 DSH 模型生成。'}
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {/* QR Modal */}
      {qrModalOpen && (
        <div style={modalBackdropStyle}>
          <div style={modalCardStyle}>
            <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 10 }}>网易云音乐扫码登录 / 切号</div>
            {qrImg ? (
              <img src={qrImg} alt="网易云登录二维码" style={{ width: 200, height: 200, borderRadius: 8, background: '#fff' }} />
            ) : (
              <div style={{ height: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13 }}>
                加载中…
              </div>
            )}
            <div style={{ fontSize: 13, marginTop: 10, color: 'var(--dsw-alias-text-secondary, #9aa0a8)' }}>
              {qrStatusText}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
              <button type="button" onClick={() => void openQrLogin()} style={ghostBtnStyle}>刷新二维码</button>
              <button type="button" onClick={() => setQrModalOpen(false)} style={primaryBtnStyle}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {/* Settings Drawer */}
      {showSettings && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="电台设置"
          style={drawerBackdropStyle}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setShowSettings(false);
            }
          }}
        >
          <aside style={drawerPanelStyle}>
            <div style={drawerHeaderStyle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 15 }}>
                <Settings size={16} color="var(--dsw-alias-brand-primary, #4d6bfe)" />
                <span>电台设置</span>
              </div>
              <button
                type="button"
                aria-label="关闭设置"
                onClick={() => setShowSettings(false)}
                style={ghostBtnStyle}
              >
                <X size={15} />
              </button>
            </div>

            {!settings ? (
              <div style={{ padding: '20px 0', fontSize: 13, color: 'var(--dsw-alias-text-secondary, #6b7280)' }}>
                正在加载设置…
              </div>
            ) : (
              <div style={drawerBodyStyle}>
                <label style={drawerFieldStyle}>
                  <span style={drawerLabelStyle}>选曲倾向</span>
                  <select
                    value={settings.discoveryMode}
                    onChange={(e) => void updateSettings({ discoveryMode: e.target.value as 'explore' | 'comfort' })}
                    style={{ ...selectStyle, width: '100%' }}
                  >
                    <option value="explore">探索发现 (Explore)</option>
                    <option value="comfort">舒适常听 (Comfort)</option>
                  </select>
                </label>

                <label style={drawerFieldStyle}>
                  <span style={drawerLabelStyle}>每次补歌首数（1 ~ 10）</span>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={settings.autoFillBatchSize}
                    onChange={(e) => void updateSettings({ autoFillBatchSize: Number(e.target.value) || 2 })}
                    style={{ ...inputStyle, width: '100%', boxSizing: 'border-box' }}
                  />
                </label>

                <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, cursor: 'pointer' }}>
                  <span style={drawerLabelStyle}>每日电台主题</span>
                  <input
                    type="checkbox"
                    checked={settings.dailyThemeEnabled}
                    onChange={(e) => void updateSettings({ dailyThemeEnabled: e.target.checked })}
                  />
                </label>

                <label style={drawerFieldStyle}>
                  <span style={drawerLabelStyle}>所在城市（用于天气与时段氛围）</span>
                  <input
                    type="text"
                    placeholder="如 Beijing / Shanghai"
                    defaultValue={settings.city ?? ''}
                    onBlur={(e) => void updateSettings({ city: e.target.value.trim() || null })}
                    style={{ ...inputStyle, width: '100%', boxSizing: 'border-box' }}
                  />
                </label>

                {settings.tts.enabled && (settings.tts.provider === 'tencent-cloud' || settings.tts.provider === 'aliyun-qwen') && (
                  <label style={drawerFieldStyle}>
                    <span style={drawerLabelStyle}>串场音色</span>
                    <select
                      value={settings.tts.voice}
                      onChange={(e) => void updateSettings({ ttsVoice: e.target.value })}
                      style={selectStyle}
                    >
                      {settings.tts.provider === 'tencent-cloud'
                        ? TENCENT_TTS_VOICES.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.label} ({v.id})
                            </option>
                          ))
                        : QWEN3_TTS_VOICES.map((v) => (
                            <option key={v} value={v}>
                              {v}
                            </option>
                          ))}
                    </select>
                  </label>
                )}

                <div style={drawerInfoBoxStyle}>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>运行时信息</div>
                  <div>大模型路由：由 DSH 全局会话自动托管</div>
                  <div>
                    串场语音（TTS）：
                    {settings.tts.enabled ? `${settings.tts.provider} (${settings.tts.voice})` : '纯文本串场字幕'}
                  </div>
                </div>
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

const panelRootStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  height: '100%',
  overflow: 'auto',
  padding: '16px 20px 80px',
  gap: 14,
  color: 'var(--dsw-alias-text-primary, inherit)',
  background: 'var(--dsw-alias-bg-primary, transparent)'
};

const headerStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  flexWrap: 'wrap',
  paddingBottom: 10,
  borderBottom: '1px solid var(--dsw-alias-border-subtle, rgba(255,255,255,0.1))'
};

const mainGridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
  gap: 16,
  alignItems: 'start'
};

const deckColumnStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 12
};

const deckCardStyle: React.CSSProperties = {
  padding: 16,
  borderRadius: 14,
  border: '1px solid var(--dsw-alias-border-subtle, rgba(255,255,255,0.1))',
  background: 'var(--dsw-alias-bg-secondary, rgba(255,255,255,0.03))'
};

const largeCoverFallbackStyle: React.CSSProperties = {
  width: 96,
  height: 96,
  borderRadius: 12,
  background: 'var(--dsw-alias-bg-muted, rgba(255,255,255,0.08))',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0
};

const segueBannerStyle: React.CSSProperties = {
  marginTop: 12,
  padding: '8px 12px',
  borderRadius: 10,
  background: 'var(--dsw-alias-bg-elevated, rgba(77, 107, 254, 0.12))',
  fontSize: 13,
  lineHeight: 1.5
};

const lyricBoxStyle: React.CSSProperties = {
  marginTop: 12,
  padding: '10px 12px',
  borderRadius: 10,
  background: 'var(--dsw-alias-bg-secondary, rgba(128, 128, 128, 0.08))',
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  textAlign: 'center'
};

const queueRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '8px 10px',
  borderRadius: 8
};

const emptyLoginBoxStyle: React.CSSProperties = {
  margin: '48px auto',
  padding: 28,
  borderRadius: 16,
  border: '1px solid var(--dsw-alias-border-subtle, rgba(255,255,255,0.1))',
  background: 'var(--dsw-alias-bg-secondary, rgba(255,255,255,0.03))',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  textAlign: 'center'
};

const drawerBackdropStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 75,
  background: 'rgba(0, 0, 0, 0.35)',
  display: 'flex',
  justifyContent: 'flex-end'
};

const drawerPanelStyle: React.CSSProperties = {
  width: 360,
  maxWidth: '90vw',
  height: '100%',
  background: 'var(--dsw-alias-bg-primary, var(--dsw-alias-bg-elevated, #ffffff))',
  color: 'var(--dsw-alias-text-primary, inherit)',
  borderLeft: '1px solid var(--dsw-alias-border-subtle, rgba(128, 128, 128, 0.2))',
  boxShadow: '-8px 0 30px rgba(0, 0, 0, 0.16)',
  padding: '18px 20px',
  display: 'flex',
  flexDirection: 'column',
  gap: 16,
  overflowY: 'auto',
  boxSizing: 'border-box'
};

const drawerHeaderStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  paddingBottom: 12,
  borderBottom: '1px solid var(--dsw-alias-border-subtle, rgba(128, 128, 128, 0.2))'
};

const drawerBodyStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 16
};

const drawerFieldStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6
};

const drawerLabelStyle: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 500
};

const drawerInfoBoxStyle: React.CSSProperties = {
  marginTop: 4,
  padding: '10px 12px',
  borderRadius: 10,
  background: 'var(--dsw-alias-bg-secondary, rgba(128, 128, 128, 0.08))',
  fontSize: 12,
  lineHeight: 1.6,
  color: 'var(--dsw-alias-text-secondary, #6b7280)'
};

const errorBannerStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '8px 12px',
  borderRadius: 10,
  background: 'rgba(220, 38, 38, 0.1)',
  border: '1px solid rgba(220, 38, 38, 0.25)',
  color: 'var(--dsw-alias-text-danger, #b91c1c)',
  fontSize: 13
};

const accountBadgeStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '4px 10px',
  borderRadius: 9999,
  background: 'var(--dsw-alias-bg-muted, rgba(255,255,255,0.08))',
  fontSize: 12
};

const primaryBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '6px 12px',
  borderRadius: 8,
  border: 'none',
  background: 'var(--dsw-alias-brand-primary, #4d6bfe)',
  color: '#ffffff',
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer'
};

const ghostBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '5px 10px',
  borderRadius: 8,
  border: '1px solid var(--dsw-alias-border-subtle, rgba(255,255,255,0.14))',
  background: 'transparent',
  color: 'inherit',
  fontSize: 12,
  cursor: 'pointer'
};

const inputStyle: React.CSSProperties = {
  padding: '6px 10px',
  borderRadius: 8,
  border: '1px solid var(--dsw-alias-border-subtle, rgba(255,255,255,0.16))',
  background: 'var(--dsw-alias-bg-elevated, rgba(0,0,0,0.2))',
  color: 'inherit',
  fontSize: 12
};

const selectStyle: React.CSSProperties = {
  ...inputStyle,
  cursor: 'pointer'
};

const timeLabelStyle: React.CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-text-secondary, #9aa0a8)',
  fontVariantNumeric: 'tabular-nums',
  minWidth: 34
};

const modalBackdropStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 80,
  background: 'rgba(0, 0, 0, 0.6)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center'
};

const modalCardStyle: React.CSSProperties = {
  padding: 22,
  borderRadius: 16,
  background: 'var(--dsw-alias-bg-elevated, #1c1e26)',
  border: '1px solid var(--dsw-alias-border-subtle, rgba(255,255,255,0.14))',
  textAlign: 'center',
  minWidth: 280
};
