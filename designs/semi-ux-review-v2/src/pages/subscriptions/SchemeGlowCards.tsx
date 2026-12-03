import { Spin } from '@douyinfe/semi-ui';
import { IconChevronRight } from '@douyinfe/semi-icons';
import { formatBytes } from '../../lib/format';
import { DiffBadge } from '../../components/DiffAnnotations';
import { ActionMenu } from '../../components/Primitives';
import { QuotaBar, SubscriptionInfoPopover, type SchemeViewProps } from './shared';

/**
 * 精炼微光卡（延续 应用页 · 品牌微光卡 风格）
 * - 等高 178px，三段式骨架：顶栏身份 + 焦点配额/告警 + 软灰底集成胶囊；
 * - 顶缘微光随健康/高危/失败语义柔和变色，每项信息仅保留一处，零冗余文本。
 */
export function SchemeGlowCards({
  items,
  onUpdate,
  onViewNodes,
  onEdit,
  onEditAdvanced,
  onDelete,
}: SchemeViewProps) {
  return (
    <div className="sub-glow-grid">
      {items.map((vm) => {
        const {
          sub: s,
          busy,
          host,
          failedReason,
          hasQuota,
          used,
          total,
          remaining,
          pct,
          daysLabel,
          quotaTone,
          cardTone,
          relativeUpdated,
          intervalLabel,
          fallbackLabel,
          protocols,
        } = vm;

        const dotColor = busy ? '#0071E6' : failedReason ? '#C42B1C' : '#12A150';

        return (
          <div
            key={s.id}
            className={`sub-glow-card tone-${cardTone}`}
          >
            <div className="sub-glow-ambient" aria-hidden />

            {/* 1. 顶栏：名称 + 极简副标 + 微光工具按钮 */}
            <div className="sub-glow-head">
              <div className="sub-glow-title-wrap">
                <div className="sub-glow-name-row">
                  {busy ? (
                    <Spin size="small" />
                  ) : (
                    <span className="sub-dot" style={{ background: dotColor }} />
                  )}
                  <span className="sub-glow-name" title={s.name}>
                    {s.name}
                  </span>
                </div>
                <span className={`sub-glow-sub ${failedReason ? 'err' : ''}`}>
                  {busy
                    ? '正在更新订阅…'
                    : failedReason
                      ? `同步失败 · ${relativeUpdated}`
                      : `${host} · ${relativeUpdated}`}
                </span>
              </div>

              <div className="sub-glow-tools">
                <SubscriptionInfoPopover vm={vm} position="bottomRight" />

                <div className="sub-more-trigger">
                  <ActionMenu
                    label={s.name}
                    items={[
                      { label: '编辑订阅', onClick: () => onEdit(s) },
                      { label: '设置备用代理', onClick: () => onEditAdvanced(s) },
                      {
                        label: '删除订阅',
                        danger: true,
                        dividerBefore: true,
                        onClick: () => onDelete(s),
                      },
                    ]}
                  />
                </div>
              </div>
            </div>

            {/* 2. 中栏：仅保留 1 个视觉焦点（剩余流量主锚点 / 失败直连修复 / 无配额降级） */}
            <div className="sub-glow-mid">
              {failedReason ? (
                <div className="sub-glow-err-box">
                  <span className="sub-glow-err-msg" title={failedReason}>
                    {failedReason}
                  </span>
                  <div className="sub-glow-err-foot">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span>{fallbackLabel ? `备用：${fallbackLabel}` : '未设置备用代理'}</span>
                      <DiffBadge id={12} position="top" />
                    </span>
                    <button
                      type="button"
                      className="sub-glow-link-btn"
                      onClick={() => onEditAdvanced(s)}
                    >
                      设置备用代理 →
                    </button>
                  </div>
                </div>
              ) : hasQuota && used != null && total != null && remaining != null ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div className="sub-glow-hero-row">
                    <span className="sub-glow-hero-val tabular-nums">
                      剩余 {formatBytes(remaining)}
                    </span>
                    {daysLabel && (
                      <span className={`sub-expiry-pill ${quotaTone} tabular-nums`}>
                        {daysLabel === '今日到期' ? daysLabel : `${daysLabel}到期`}
                      </span>
                    )}
                  </div>

                  <QuotaBar pct={pct} tone={quotaTone} />

                  <div className="sub-glow-quota-meta tabular-nums">
                    <span>
                      已用 {formatBytes(used)} / {formatBytes(total)}
                    </span>
                    <span
                      style={{
                        fontWeight: 600,
                        color:
                          quotaTone === 'red'
                            ? '#C42B1C'
                            : quotaTone === 'amber'
                              ? '#B45309'
                              : '#475569',
                      }}
                    >
                      {pct}%
                    </span>
                  </div>
                </div>
              ) : (
                <div className="sub-glow-noquota">
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <span style={{ fontSize: 13, fontWeight: 500, color: '#475569' }}>
                      未提供流量配额
                    </span>
                    <span style={{ fontSize: 11.5, color: '#8c96a6' }}>{intervalLabel}</span>
                  </div>
                  {protocols.length > 0 && (
                    <div className="sub-glow-proto-row">
                      {protocols.map((p) => (
                        <span key={p} className="sub-proto-tag">
                          {p}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* 3. 底栏：延续 .v2-surface-pill 软灰集成胶囊 */}
            <div className="sub-glow-pill">
              <button
                type="button"
                className="sub-glow-pill-main tabular-nums"
                onClick={() => onViewNodes(s.id)}
              >
                <span>查看 {s.nodes.length} 个节点</span>
                <IconChevronRight size="extra-small" style={{ color: '#647082' }} />
              </button>

              <button
                type="button"
                className={`sub-glow-pill-act ${failedReason ? 'err' : ''}`}
                disabled={busy}
                onClick={() => onUpdate(s)}
              >
                {busy ? '更新中' : failedReason ? '重试' : '更新'}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
