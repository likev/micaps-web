// i18nExtras.js - Localized strings for high-cadence time scrubber and multi-user profiles
export const I18N_EXTRAS = {
  // High-Cadence Observation Time Scrubber
  "timeline.view.slider": { en: "Slider", zh: "滑块" },
  "timeline.view.chips": { en: "Chips", zh: "标签" },
  "timeline.view.auto": { en: "Auto", zh: "自动" },
  "timeline.view.toggleTitle": { en: "Switch between continuous time scrubber and discrete chips", zh: "切换连续时间滑块与离散时次标签" },
  "timeline.range.label": { en: "Observation time window range", zh: "观测时间窗口范围" },
  "timeline.range.3h": { en: "3h", zh: "3小时" },
  "timeline.range.6h": { en: "6h", zh: "6小时" },
  "timeline.range.24h": { en: "24h", zh: "24小时" },
  "timeline.range.all": { en: "All", zh: "全部" },
  "timeline.scans": { en: "scans", zh: "时次" },

  // Multi-User Configuration Profiles
  "user.profile": { en: "Profile", zh: "配置用户" },
  "user.systemDefault": { en: "System Default", zh: "系统默认" },
  "user.customOverride": { en: "Custom Override", zh: "用户自定义" },
  "user.inheritingDefault": { en: "Inheriting Default", zh: "继承默认配置" },
  "user.newProfile": { en: "+ New Profile", zh: "+ 新建用户" },
  "user.profileId": { en: "Profile ID", zh: "用户 ID" },
  "user.profileName": { en: "Display Name", zh: "显示名称" },
  "user.cloneFrom": { en: "Clone From", zh: "复制来源" },
  "user.create": { en: "Create", zh: "创建" },
  "user.cancel": { en: "Cancel", zh: "取消" },
  "user.resetDefault": { en: "↺ Reset Default", zh: "↺ 恢复默认" },
  "user.resetConfirm": { en: "Reset this user's custom config and colormaps back to System Default?", zh: "确定将该用户的自定义配置和色标恢复为系统默认吗？" },
  "user.delete": { en: "Delete", zh: "删除" },
  "user.deleteConfirm": { en: "Delete user profile \"{name}\" and its custom configuration?", zh: "确定删除用户配置 \"{name}\" 及其所有自定义文件吗？" },

  // Dataset Layer Load Mode (Replace vs Overlay)
  "status.loadMode": { en: "Load", zh: "加载" },
  "status.loadModeReplace": { en: "Replace", zh: "替换" },
  "status.loadModeOverlay": { en: "Overlay", zh: "叠加" },
  "status.loadModeTitleReplace": { en: "Dataset Load Mode: Replace — loading a dataset replaces current window layers (Click to switch to Overlay mode)", zh: "数据集加载模式: 替换 — 加载新数据集将替换当前窗口图层 (点击切换为叠加模式)" },
  "status.loadModeTitleOverlay": { en: "Dataset Load Mode: Overlay — loading a dataset overlays onto current window layers (Click to switch to Replace mode)", zh: "数据集加载模式: 叠加 — 加载新数据集将叠加到当前窗口图层 (点击切换为替换模式)" },

  // Dataset Layer Grouping in Layers Panel
  "layers.group.active": { en: "Active", zh: "当前控制" },
  "layers.group.focusTitle": { en: "Click to focus this dataset group (controls Timeline, Level/Channel selector, and ↑/↓ keys)", zh: "点击聚焦此数据集分组 (接管时间轴、层级/通道选择器与 ↑/↓ 快捷键)" },
  "layers.group.toggleVisTitle": { en: "Show/Hide all layers in this dataset group", zh: "显示/隐藏该数据集分组下的全部图层" },
  "layers.group.removeTitle": { en: "Remove dataset group and all its layers", zh: "移除该数据集分组及其所有图层" },
  "layers.group.basemap": { en: "Basemap", zh: "底图" },
};
