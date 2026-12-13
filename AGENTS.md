## 操作规则

- 回答完问题或完成任务后，不要重启 VS Code 插件；只有登录或退出登录时例外。

## UI 规范

- 所有纯图标按钮（icon-only button，如文件夹、外链、删除等仅显示图标而无可见文字的按钮）必须使用 `@kqa/ui/components/tooltip` 的 `TooltipHint` 提供悬停文字提示，同时保留 `aria-label` 供无障碍访问。
