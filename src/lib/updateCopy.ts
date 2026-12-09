import i18n from "../i18n";

export function uacNote(): string {
  return i18n.t("settings:uacNote");
}

export const UAC_NOTE = "若服务组件有更新，安装时会请求一次管理员权限（UAC）。";
