import { errorText, t, locale } from "../lib/i18n";
import {
  ArrowUpCircle,
  ExternalLink,
  Github,
  ScrollText,
  Mail,
  MessageSquare,
  Power,
  RefreshCw,
} from "lucide-react";
import { useState } from "react";
import { BrandLogo } from "../components/BrandLogo";
import {
  checkForUpdates,
  openAboutLink,
  setAutomatic,
  setSkipped,
  useUpdates,
} from "../lib/updates";

// 仅显示纯文本摘要。完整排版和外链留在 GitHub 发布页。
function summary(notes: string = "") {
  const lines = notes.split(/\r?\n/).map((line) => line.trim());
  const changes = lines.filter((line) => /^[-*+]\s/.test(line));
  return (
    changes.length
      ? changes
      : lines.filter((line) => line && !/^(\||#|\x60\x60\x60)/.test(line))
  )
    .slice(0, 5)
    .map((line) =>
      line
        .replace(/^[-*+]\s/, "• ")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/\*\*|\x60/g, ""),
    )
    .join("\n")
    .slice(0, 500);
}

export function AboutSettings({ currentVersion }: { currentVersion: string }) {
  const { automatic, checking, result, attemptedAt, error, skipped } =
    useUpdates();
  const [openError, setOpenError] = useState("");
  const open = async (link: Parameters<typeof openAboutLink>[0]) => {
    setOpenError("");
    try {
      await openAboutLink(link);
    } catch (reason) {
      setOpenError(errorText(reason));
    }
  };
  const isSkipped = !!result && skipped === result.latestVersion;
  const lastCheck =
    result &&
    new Date(result.checkedAt).toLocaleString(locale(), { hour12: false });
  return (
    <div className="settings-body about-settings">
      <section
        className="settings-section"
        aria-labelledby="version-settings"
        data-setting="version"
      >
        <div className="version-summary">
          <div className="settings-section-heading">
            <BrandLogo />
            <div>
              <h2 id="version-settings">{t("柯基盒 · CorgiBox")}</h2>
              <p>
                {t("当前版本")}{" "}
                <strong>
                  {currentVersion
                    ? currentVersion === t("未知")
                      ? t("未知")
                      : `v${currentVersion}`
                    : t("正在读取…")}
                </strong>
              </p>
            </div>
          </div>
          <button
            type="button"
            className="primary-button"
            data-setting="check-update"
            disabled={checking}
            onClick={() => void checkForUpdates()}
          >
            <RefreshCw size={15} />
            {checking ? t("正在检查…") : t("检查更新")}
          </button>
        </div>
        <div className="update-status" role="status">
          {checking ? (
            t("正在查询 GitHub Releases…")
          ) : error ? (
            <>
              <span className="about-error">{errorText(error)}</span>
              <button
                type="button"
                className="release-action"
                onClick={() => void open("releases")}
              >
                {t("在浏览器查看版本")} <ExternalLink size={12} />
              </button>
            </>
          ) : (
            result &&
            !result.available &&
            (result.checkedAt === attemptedAt &&
            Date.now() - result.checkedAt < 86400000
              ? t("当前已是最新版本")
              : t("上次检查时已是最新版本"))
          )}
          {!checking && !error && result?.retryAt && (
            <small>
              {t("已通过 GitHub 发布页核对版本号。API 限流，")}
              {new Date(result.retryAt * 1000).toLocaleString(locale(), {
                hour12: false,
              })}
              {t("后可重试获取详情。")}
            </small>
          )}
          {lastCheck && (
            <small>
              {t("上次成功检查")} {lastCheck}
            </small>
          )}
        </div>
        {result?.available && (
          <div className="update-release">
            <div className="version-summary">
              <strong>
                <ArrowUpCircle size={16} />
                {t("发现新版本 v")}
                {result.latestVersion}
              </strong>
              <button
                type="button"
                className="release-action"
                disabled={checking}
                onClick={() => setSkipped(!isSkipped)}
              >
                {isSkipped ? t("恢复提醒") : t("跳过此版本")}
              </button>
            </div>
            <div className="release-meta">
              {result.publishedAt && (
                <span>
                  {new Date(result.publishedAt).toLocaleDateString(locale())}{" "}
                  {t("发布")}
                </span>
              )}
              <span>
                {result.arch === "arm64"
                  ? "Apple Silicon（arm64）"
                  : "Intel（x86_64）"}
              </span>
              {result.package && (
                <span>{(result.package.size / 1048576).toFixed(1)} MB</span>
              )}
            </div>
            {isSkipped && (
              <small>{t("已关闭此版本的侧栏提醒，后续版本仍会提示。")}</small>
            )}
            {result.notes && (
              <p className="release-notes">{summary(result.notes)}</p>
            )}
            {result.package && (
              <button
                type="button"
                className="release-action"
                onClick={() => void open("download")}
              >
                {t("完整更新日志")} <ExternalLink size={12} />
              </button>
            )}
            <div className="release-download">
              <span>
                {result.package
                  ? result.package.name
                  : result.retryAt
                    ? t("请在发布页选择对应芯片的 DMG 安装包。")
                    : t("暂未找到适合这台 Mac 的安装包，请查看发布说明。")}
              </span>
              <button
                type="button"
                className="icon-text-button"
                onClick={() => void open("download")}
              >
                {result.package ? t("前往 GitHub 下载") : t("查看完整发布说明")}{" "}
                <ExternalLink size={14} />
              </button>
            </div>
          </div>
        )}
        <div className="clipboard-pause-setting" data-setting="auto-update">
          <div>
            <strong>{t("自动检查更新")}</strong>
            <span>
              {t(
                "每 24 小时查询 GitHub，发现新版时在侧栏提示。不会自动下载或安装。",
              )}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-label={t("自动检查更新")}
            aria-checked={automatic}
            className={automatic ? "active" : ""}
            onClick={() => setAutomatic(!automatic)}
          >
            <Power size={15} />
            {automatic ? t("已开启") : t("已关闭")}
          </button>
        </div>
        <div className="about-links">
          <button
            type="button"
            className="icon-text-button"
            data-setting="project"
            onClick={() => void open("project")}
          >
            <Github size={15} /> {t("GitHub 项目主页")}
          </button>
          <button
            type="button"
            className="icon-text-button"
            data-setting="releases"
            onClick={() => void open("releases")}
          >
            <ExternalLink size={14} /> {t("版本发布页")}
          </button>
          <button
            type="button"
            className="icon-text-button"
            data-setting="licenses"
            title={t("使用文本编辑打开随应用附带的许可和源码获取说明")}
            onClick={() => void open("licenses")}
          >
            <ScrollText size={15} /> {t("第三方开源许可")}
          </button>
        </div>
      </section>
      <section
        className="settings-section"
        aria-labelledby="feedback-title"
        data-setting="feedback"
      >
        <div className="settings-section-heading">
          <span className="settings-section-icon">
            <MessageSquare size={18} />
          </span>
          <div>
            <h2 id="feedback-title">{t("问题反馈")}</h2>
            <p>
              {t("可在 GitHub 提交问题，也可发邮件至")}{" "}
              <span className="feedback-address">hicorgihome@163.com</span>。
            </p>
          </div>
        </div>
        <div className="about-links">
          <button
            type="button"
            className="icon-text-button"
            data-setting="issues"
            onClick={() => void open("issues")}
          >
            <Github size={15} /> GitHub Issues
          </button>
          <button
            type="button"
            className="icon-text-button"
            onClick={() => void open("feedback")}
          >
            <Mail size={15} /> {t("写邮件反馈")}
          </button>
        </div>
      </section>
      {openError && (
        <div className="settings-status is-error" role="alert">
          {openError}
        </div>
      )}
    </div>
  );
}
