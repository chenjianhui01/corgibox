import {
  Bell,
  Database,
  Keyboard,
  Monitor,
  ScanText,
  ShieldCheck,
} from "lucide-react";

const sections = [
  { icon: Monitor, title: "截图与标注", detail: "默认保存、复制和贴图行为" },
  { icon: ScanText, title: "OCR 与翻译", detail: "识别语言、代码模式和系统翻译" },
  { icon: Keyboard, title: "快捷键", detail: "截图、OCR、快速面板和冲突检测" },
  { icon: Database, title: "存储与清理", detail: "90 天保留、5 GB 容量和永久收藏" },
  { icon: ShieldCheck, title: "隐私与权限", detail: "屏幕录制、辅助功能与敏感内容过滤" },
  { icon: Bell, title: "通知", detail: "后台 OCR 与诊断完成提醒" },
];

export function SettingsView() {
  return (
    <div className="page">
      <header className="page-header">
        <div className="title-group">
          <p className="eyebrow">PREFERENCES</p>
          <h1>设置</h1>
          <p>首版先建立设置结构与默认值，后续逐项接入真实配置。</p>
        </div>
      </header>
      <section className="settings-grid" aria-label="设置分类">
        {sections.map(({ icon: Icon, title, detail }) => (
          <button key={title} className="settings-card">
            <Icon size={20} />
            <span>
              <strong>{title}</strong>
              <small>{detail}</small>
            </span>
          </button>
        ))}
      </section>
    </div>
  );
}
