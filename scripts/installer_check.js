// macOS Installer 的 JavaScript 环境。保持 ES5 语法，旧系统也能显示拒绝原因。
function checkCompatibility(minimum, expected) {
    function reject(message) {
        my.result.type = "Fatal";
        my.result.message = message;
        return false;
    }
    var version = system.version.ProductVersion;
    if (!version || system.compareVersions(version, minimum) < 0) {
        return reject("柯基盒需要 macOS " + minimum + " 或更高版本。当前为 " +
                      (version || "未知版本") + "，请先检查系统更新。 macOS " + minimum + " or later is required.");
    }
    var machine = system.sysctl("hw.machine");
    var apple = machine === "arm64";
    // Rosetta 中 hw.machine 可为 x86_64。旧 Intel Mac 可能没有 hw.optional.arm64。
    try {
        apple = apple || Number(system.sysctl("hw.optional.arm64")) === 1;
    } catch (ignored) {}
    if (!apple && machine !== "x86_64") {
        return reject("无法确定这台 Mac 的芯片类型，请在“关于本机”中检查。 Unable to detect the processor. Check About This Mac.");
    }
    if (apple && expected !== "arm64") {
        return reject("这台 Mac 使用 Apple 芯片，请改用柯基盒 Apple Silicon（arm64）安装包。 Download the arm64 installer for this Mac.");
    }
    if (!apple && expected !== "x86_64") {
        return reject("这台 Mac 使用 Intel 处理器，请改用柯基盒 Intel（x86_64）安装包。 Download the x86_64 installer for this Mac.");
    }
    return true;
}
