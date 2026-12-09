import { useTranslation } from "react-i18next";
import { Button, Card, Empty, Space, Spin, Tag, Typography } from "@douyinfe/semi-ui-19";
import { IconChevronRight, IconRefresh } from "@douyinfe/semi-icons";
import { formatBytes } from "../../lib/format";
import { ActionMenu } from "../../components/Primitives";
import { QuotaBar, SubscriptionInfoPopover, type SchemeViewProps } from "./shared";

/**
 * 订阅卡片
 * - 等高骨架：顶栏身份 + 焦点配额/告警 + 底部操作栏；
 * - 每项信息仅保留一处，零冗余文本。
 */
export function SchemeGlowCards({
  items,
  onUpdate,
  onViewNodes,
  onEdit,
  onEditAdvanced,
  onDelete,
}: SchemeViewProps) {
  const { t } = useTranslation("subscriptions");
  if (items.length === 0) {
    return <Empty description={t("cards.empty")} />;
  }

  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fill, minmax(276px, 1fr))",
        gap: 14,
        paddingBottom: 16,
      }}
    >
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
          days,
          daysLabel,
          quotaTone,
          cardTone,
          relativeUpdated,
          intervalLabel,
          fallbackLabel,
          protocols,
        } = vm;

        const dotColor = failedReason
          ? "var(--semi-color-danger)"
          : "var(--semi-color-success)";

        return (
          <Card
            key={s.id}
            bordered
            shadows="hover"
            style={{
              borderColor:
                cardTone === "error"
                  ? "var(--semi-color-danger-light-active)"
                  : cardTone === "warn"
                    ? "var(--semi-color-warning-light-active)"
                    : undefined,
            }}
            bodyStyle={{
              height: 184,
              padding: "14px 16px",
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
              boxSizing: "border-box",
            }}
          >
            {/* 1. 顶栏：名称 + 极简副标 + 工具按钮 */}
            <div
              style={{
                display: "flex",
                alignItems: "flex-start",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <div style={{ minWidth: 0, flex: 1, display: "flex", flexDirection: "column", gap: 2 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                  {busy ? (
                    <Spin size="small" />
                  ) : (
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: "50%",
                        flexShrink: 0,
                        backgroundColor: dotColor,
                      }}
                    />
                  )}
                  <Typography.Text
                    strong
                    ellipsis={{ showTooltip: true }}
                    style={{ fontSize: 15, minWidth: 0 }}
                  >
                    {s.name}
                  </Typography.Text>
                </div>
                <Typography.Text
                  size="small"
                  type={failedReason ? "danger" : "tertiary"}
                  ellipsis={{ showTooltip: false }}
                  style={{ minWidth: 0 }}
                >
                  {busy
                    ? t("cards.updatingSubtitle")
                    : failedReason
                      ? t("cards.syncFailedSubtitle", { time: relativeUpdated })
                      : `${host} · ${relativeUpdated}`}
                </Typography.Text>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 2, flexShrink: 0 }}>
                <SubscriptionInfoPopover vm={vm} position="bottomRight" />

                <ActionMenu
                  label={s.name}
                  items={[
                    { label: t("cards.menuEdit"), onClick: () => onEdit(s) },
                    { label: t("cards.menuFallback"), onClick: () => onEditAdvanced(s) },
                    {
                      label: t("cards.menuDelete"),
                      danger: true,
                      dividerBefore: true,
                      onClick: () => onDelete(s),
                    },
                  ]}
                />
              </div>
            </div>

            {/* 2. 中栏：仅保留 1 个视觉焦点（剩余流量主锚点 / 失败直连修复 / 无配额降级） */}
            <div style={{ display: "flex", flexDirection: "column", justifyContent: "center" }}>
              {failedReason ? (
                <div
                  style={{
                    padding: "7px 10px",
                    borderRadius: "var(--semi-border-radius-medium)",
                    backgroundColor: "var(--semi-color-danger-light-default)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 4,
                  }}
                >
                  <Typography.Text
                    type="danger"
                    size="small"
                    strong
                    ellipsis={{ showTooltip: true }}
                  >
                    {failedReason}
                  </Typography.Text>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <Typography.Text
                      type="tertiary"
                      size="small"
                      ellipsis={{ showTooltip: false }}
                      style={{ minWidth: 0 }}
                    >
                      {fallbackLabel
                        ? t("cards.fallbackSet", { label: fallbackLabel })
                        : t("cards.fallbackUnset")}
                    </Typography.Text>
                    <Button
                      size="small"
                      theme="borderless"
                      type="danger"
                      style={{ height: 22, padding: "0 4px", fontSize: 12, flexShrink: 0 }}
                      onClick={() => onEditAdvanced(s)}
                    >
                      {t("cards.setFallbackCta")}
                    </Button>
                  </div>
                </div>
              ) : hasQuota && used != null && total != null && remaining != null ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <Typography.Text
                      strong
                      className="tabular-nums"
                      style={{ fontSize: 17, lineHeight: 1.2 }}
                    >
                      {t("cards.remaining", { amount: formatBytes(remaining) })}
                    </Typography.Text>
                    {daysLabel && (
                      <Tag
                        size="small"
                        color={
                          quotaTone === "red"
                            ? "red"
                            : quotaTone === "amber"
                              ? "amber"
                              : "blue"
                        }
                        className="tabular-nums"
                      >
                        {days === 0 ? daysLabel : t("cards.expiresIn", { days: daysLabel })}
                      </Tag>
                    )}
                  </div>

                  <QuotaBar pct={pct} tone={quotaTone} />

                  <div
                    className="tabular-nums"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                    }}
                  >
                    <Typography.Text type="tertiary" size="small">
                      {t("cards.usedOfTotal", {
                        used: formatBytes(used),
                        total: formatBytes(total),
                      })}
                    </Typography.Text>
                    <Typography.Text
                      size="small"
                      strong
                      type={
                        quotaTone === "red"
                          ? "danger"
                          : quotaTone === "amber"
                            ? "warning"
                            : "secondary"
                      }
                    >
                      {pct}%
                    </Typography.Text>
                  </div>
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <Typography.Text type="secondary" size="small">
                      {t("cards.noQuota")}
                    </Typography.Text>
                    <Typography.Text type="tertiary" size="small">
                      {intervalLabel}
                    </Typography.Text>
                  </div>
                  {protocols.length > 0 && (
                    <Space spacing={4} wrap>
                      {protocols.map((p) => (
                        <Tag key={p} size="small" color="grey">
                          {p}
                        </Tag>
                      ))}
                    </Space>
                  )}
                </div>
              )}
            </div>

            {/* 3. 底栏：查看节点 + 更新按钮 */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingTop: 6,
                borderTop: "1px solid var(--semi-color-border)",
              }}
            >
              <Button
                size="small"
                theme="borderless"
                type="tertiary"
                icon={<IconChevronRight size="extra-small" />}
                iconPosition="right"
                className="tabular-nums"
                style={{ padding: "0 6px" }}
                onClick={() => onViewNodes(s.id)}
              >
                {t("cards.viewNodes", { count: s.nodes.length })}
              </Button>

              <Button
                size="small"
                theme="light"
                type={failedReason ? "danger" : "primary"}
                icon={<IconRefresh size="extra-small" />}
                loading={busy}
                onClick={() => onUpdate(s)}
              >
                {busy
                  ? t("cards.updatingBtn")
                  : failedReason
                    ? t("cards.retryBtn")
                    : t("cards.updateBtn")}
              </Button>
            </div>
          </Card>
        );
      })}
    </div>
  );
}
