/*
 * 从 server.js 行 1931-2027 抽取。
 * 正文为字节级剪切，未做任何改写。
 *
 * 本模块是 lib 模块：顶层声明即对外 API（见文件末尾的 module.exports）。
 * ⚠️ 若其中包含基于 __dirname 的路径，__dirname 现在指向 DRCServer/lib，
 *    必须改成 path.join(__dirname, '..', ...) 才是原先的目录。
 */
// 本模块为纯函数，暂无外部依赖

function translateToShell(cmdType, params) {
    params = params || {};
    const pkg = typeof params.package === 'string' && /^[A-Za-z0-9_\.]+$/.test(params.package)
        ? params.package : '';
    const shellMap = {
        'reboot': 'reboot',
        'shutdown': 'reboot -p',
        'sync_time': 'settings put global auto_time 1',
        'enable_wifi': 'svc wifi enable',
        'disable_wifi': 'svc wifi disable',
        'enable_bluetooth': 'svc bluetooth enable',
        'disable_bluetooth': 'svc bluetooth disable',
        'enable_gps': 'settings put secure location_mode 3',
        'disable_gps': 'settings put secure location_mode 0',
        'enable_usb': 'setprop sys.usb.config mtp,adb',
        'disable_usb': 'setprop sys.usb.config none',
        'enable_back': 'settings put global policy_control null*',
        'disable_back': 'settings put global policy_control immersive.navigation=*',
        'enable_home': 'settings put global policy_control null*',
        'disable_home': 'settings put global policy_control immersive.navigation=*',
        'enable_recent': 'settings put global policy_control null*',
        'disable_recent': 'settings put global policy_control immersive.navigation=*',
        'enable_volume': 'settings put global policy_control null*',
        'disable_volume': 'settings put global policy_control immersive.navigation=*',
        'enable_statusbar': 'settings put global policy_control null*',
        'disable_statusbar': 'settings put global policy_control immersive.status=*',
        'enable_navigationbar': 'settings put global policy_control null*',
        'disable_navigationbar': 'settings put global policy_control immersive.navigation=*',
        'enable_screenshot': 'settings put global policy_control immersive.preconfirms=*',
        'disable_screenshot': 'settings put global policy_control immersive.preconfirms=',
        'enable_wallpaper_change': 'settings put global policy_control null*',
        'disable_wallpaper_change': 'settings put global policy_control immersive.full=*',
        'enable_lock_screen': 'settings put global policy_control null*',
        'disable_lock_screen': 'settings put global policy_control immersive.full=*',
        'enable_camera': 'pm enable com.android.camera 2>/dev/null; pm enable com.huawei.camera 2>/dev/null',
        'disable_camera': 'pm disable com.android.camera 2>/dev/null; pm disable com.huawei.camera 2>/dev/null',
        'enable_otg': 'echo 1 > /sys/class/dual_role_usb/otg_default 2>/dev/null',
        'disable_otg': 'echo 0 > /sys/class/dual_role_usb/otg_default 2>/dev/null',
        'enable_mic': 'settings put global policy_control null*',
        'disable_mic': 'settings put global policy_control immersive.full=*',
        'enable_sim': 'settings put global policy_control null*',
        'disable_sim': 'settings put global policy_control immersive.full=*',
        'enable_file_share': 'settings put global policy_control null*',
        'disable_file_share': 'settings put global policy_control immersive.full=*',
        'enable_huawei_service': 'pm enable com.huawei.android.hwouc 2>/dev/null; pm enable com.huawei.hwid 2>/dev/null',
        'disable_huawei_service': 'pm disable com.huawei.android.hwouc 2>/dev/null; pm disable com.huawei.hwid 2>/dev/null',
        'enable_power': 'settings put global policy_control null*',
        'disable_power': 'settings put global policy_control immersive.full=*',
        'enable_long_power': 'settings put global policy_control null*',
        'disable_long_power': 'settings put global policy_control immersive.full=*',
        'clear_screensaver': 'rm -rf /data/system/users/0/wallpaper* 2>/dev/null',
        'refresh_tactics': 'am broadcast -a com.linspirer.edu.REFRESH_TACTICS 2>/dev/null',
        'force_update_apps': 'am broadcast -a com.linspirer.edu.FORCE_UPDATE 2>/dev/null',
        'logout': 'am broadcast -a com.linspirer.edu.LOGOUT 2>/dev/null',
        'cancel_login': 'am broadcast -a com.linspirer.edu.CANCEL_LOGIN 2>/dev/null',
    };
    if (cmdType === 'kill_app' && pkg) return `am force-stop ${pkg}`;
    if (cmdType === 'freeze_app' && pkg) {
        // 不翻译成 shell：新版 DRC 用 Device Owner 接口冻结/解冻，不依赖 root。
        return null;
    }
    if (cmdType === 'silent_uninstall' && pkg) return `pm uninstall --user 0 ${pkg} 2>/dev/null; pm uninstall ${pkg} 2>/dev/null`;
    if (cmdType === 'clear_app_data') {
        const pkgs = params.packages;
        if (Array.isArray(pkgs) && pkgs.length) return pkgs.map(p => `pm clear ${p}`).join('; ');
        if (pkg) return `pm clear ${pkg}`;
    }
    if (cmdType === 'silent_install' && params.apk_path) return `pm install -r -d ${params.apk_path}`;
    if (cmdType === 'set_lock_screen_time') return `settings put system screen_off_timeout ${(params.seconds || 300) * 1000}`;
    if (cmdType === 'set_device_name' && params.name) return `settings put global device_name "${params.name}"`;
    if (cmdType === 'set_rotation') return `settings put system accelerometer_rotation ${params.status !== undefined ? params.status : 1}`;
    if (cmdType === 'class_begin') return 'settings put global policy_control immersive.status=*; settings put secure location_mode 0';
    if (cmdType === 'class_over') return 'settings put global policy_control null*; settings put secure location_mode 3';
    if (cmdType === 'scheduled_poweron' || cmdType === 'scheduled_poweroff') return `echo ${params.when || 0} > /sys/class/rtc/rtc0/wakealarm 2>/dev/null`;
    return shellMap[cmdType] || null;
}

// Commands handled by DRC Manager itself (must not be converted to shell).
const DRC_MANAGER_COMMANDS = new Set([
    'recover_network',
    'diagnose_network',
    'repair_webview'
]);

function validateMdmCommand(cmdType, params) {
    params = params || {};
    if (DRC_MANAGER_COMMANDS.has(cmdType)) return null;
    if (['kill_app', 'freeze_app', 'silent_uninstall'].includes(cmdType)) {
        if (typeof params.package !== 'string' || !/^[A-Za-z0-9_\.]+$/.test(params.package)) {
            return '非法包名';
        }
    }
    if (cmdType === 'clear_app_data' && params.package && !/^[A-Za-z0-9_\.]+$/.test(params.package)) {
        return '非法包名';
    }
    return null;
}

module.exports = {
    DRC_MANAGER_COMMANDS,
    translateToShell,
    validateMdmCommand
};
