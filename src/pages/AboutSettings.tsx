import {
  ArrowUpCircle,
  ExternalLink,
  Mail,
  Power,
  RefreshCw,
} from "lucide-react";
import { useState } from "react";
import { BrandLogo } from "../components/BrandLogo";
import {
  checkForUpdates,
  openAboutLink,
  setAutomatic,
  useUpdates,
} from "../lib/updates";

export function AboutSettings({ currentVersion }: { currentVersion: string }) {
  const { automatic, checking, result, attemptedAt, error } = useUpdates();
  const [openError, setOpenError] = useState("");
  const open = async (link: Parameters<typeof openAboutLink>[0]) => {
    setOpenError("");
    try {
      await openAboutLink(link);
    } catch (reason) {
      setOpenError(String(reason));
    }
  };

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
              <h2 id="version-settings">柯基盒 · CorgiBox</h2>
              <p>
                当前版本{" "}
                <strong>
                  {currentVersion
                    ? currentVersion === "未知"
                      ? "未知"
                      : `v${currentVersion}`
                    : "正在读取…"}
                </strong>
              </p>
            </div>
          </div>
          <div className="about-links">
            <button
              type="button"
              className="icon-text-button"
              data-setting="website"
              onClick={() => void open("website")}
            >
              <ExternalLink size={14} /> 官方网站
            </button>
            <button
              type="button"
              className="primary-button"
              data-setting="check-update"
              disabled={checking}
              onClick={() => void checkForUpdates()}
            >
              <RefreshCw size={15} />
              {checking ? "正在检查…" : "检查更新"}
            </button>
          </div>
        </div>
        <div className="update-status" role="status">
          {checking ? (
            "正在获取官网版本信息…"
          ) : error ? (
            <span className="about-error">{error}</span>
          ) : result &&
            !result.available &&
            result.checkedAt === attemptedAt ? (
            Date.now() - result.checkedAt < 86400000 ? (
              "当前已是最新版本"
            ) : (
              "上次检查时已是最新版本"
            )
          ) : null}
          {result && (
            <small>
              上次成功检查{" "}
              {new Date(result.checkedAt).toLocaleString("zh-CN", {
                hour12: false,
              })}
            </small>
          )}
        </div>
        {result?.available && (
          <div className="version-summary update-release">
            <strong>
              <ArrowUpCircle size={16} />
              发现新版本 v{result.latestVersion}
            </strong>
            <button
              className="icon-text-button"
              onClick={() => void open("download")}
            >
              前往官网下载 <ExternalLink size={14} />
            </button>
          </div>
        )}
        <div className="clipboard-pause-setting" data-setting="auto-update">
          <div>
            <strong>自动检查更新</strong>
            <span>
              开启后每 24
              小时检查一次，发现新版时在侧栏提示。不会自动下载或安装。
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-label="自动检查更新"
            aria-checked={automatic}
            className={automatic ? "active" : ""}
            onClick={() => setAutomatic(!automatic)}
          >
            <Power size={15} />
            {automatic ? "已开启" : "已关闭"}
          </button>
        </div>
      </section>
      <section
        className="settings-section"
        aria-labelledby="feedback-title"
        data-setting="feedback"
      >
        <div className="version-summary">
          <div className="settings-section-heading">
            <span className="settings-section-icon">
              <Mail size={18} />
            </span>
            <div>
              <h2 id="feedback-title">问题反馈</h2>
              <p>遇到问题或有改进建议，欢迎来信。</p>
              <span className="feedback-address">hicorgihome@163.com</span>
            </div>
          </div>
          <button
            className="icon-text-button"
            onClick={() => void open("feedback")}
          >
            <Mail size={15} /> 写邮件反馈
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
