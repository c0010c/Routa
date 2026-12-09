; Routa 安装程序钩子（由 Tauri 的 installer.nsi 引入）：安装后注册进程分流服务，卸载前删除它。
;
; 安装程序按 currentUser 模式运行、本身不提权，所以经 UAC 单独以管理员身份运行
; routa-procsvc.exe。用户拒绝 UAC 或命令失败都不阻断安装 / 卸载：安装时只写进详细日志，
; 之后可以在“进程分流”页面里启用组件；卸载时弹窗说明残留并可重试（静默卸载写进日志），
; 因为 Routa 卸载后就没有页面可以再删除服务和持久阻断了。
; 不在这里删除 Program Files 下的任何目录，由 routa-procsvc.exe --uninstall 负责。

!define ROUTA_PROCSVC_EXE "routa-procsvc.exe"
!define ROUTA_PROCSVC_SERVICE "RoutaProcSvc"
!define ROUTA_PROCSVC_DIR "$PROGRAMFILES64\Routa\ProcessRouting"

; 以管理员身份运行 $INSTDIR\routa-procsvc.exe，参数取自 $R9，等它退出并把结果写进日志。
; 确认执行成功时 $R7 = 1，否则（拒绝 UAC、失败、无法得知结果）$R7 = 0。
; 寄存器经 System::Store 保存和恢复（结果先算在 $8，经栈带出来）。
!macro ROUTA_PROCSVC_RUN_ELEVATED
  System::Store S
  StrCpy $8 0
  StrCpy $2 "$INSTDIR\${ROUTA_PROCSVC_EXE}"
  ; SHELLEXECUTEINFOW；fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC，nShow = SW_HIDE
  System::Call '*(&l4, i 0x140, p $HWNDPARENT, w "runas", w r2, w R9, p 0, i 0, p, p, p, p, i, p, p) p.r1'
  System::Call 'shell32::ShellExecuteExW(p r1) i.r0 ?e'
  Pop $3
  ${If} $0 = 0
    ; 1223 = ERROR_CANCELLED：用户拒绝了 UAC
    DetailPrint "进程分流组件：无法以管理员身份运行 ${ROUTA_PROCSVC_EXE}（错误 $3），已跳过"
  ${Else}
    System::Call '*$1(i, i, p, p, p, p, p, i, p, p, p, p, i, p, p.r4)'
    ${If} $4 = 0
      ; 没拿到进程句柄（例如由已有进程处理了请求），无法得知结果
      DetailPrint "进程分流组件：${ROUTA_PROCSVC_EXE} 已启动，但无法得知执行结果"
    ${Else}
      System::Call 'kernel32::WaitForSingleObject(p r4, i -1)'
      System::Call 'kernel32::GetExitCodeProcess(p r4, *i.r5)'
      System::Call 'kernel32::CloseHandle(p r4)'
      ${If} $5 = 0
        DetailPrint "进程分流组件：${ROUTA_PROCSVC_EXE} 执行成功"
        StrCpy $8 1
      ${Else}
        DetailPrint "进程分流组件：${ROUTA_PROCSVC_EXE} 执行失败（退出码 $5），已跳过"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  System::Free $1
  Push $8
  System::Store L
  Pop $R7
!macroend

; 卸载时没能删除组件：说明残留了什么、怎样手动删除（支持简体中文 / English）。
LangString ROUTA_PROCSVC_LEFTOVER ${LANG_SIMPCHINESE} "进程分流组件未能删除。服务和防护规则可能仍在，启用防泄漏的应用可能无法联网。"
LangString ROUTA_PROCSVC_LEFTOVER ${LANG_ENGLISH} "Failed to remove the Process Routing component. The service and firewall guard rules may remain active, and leak-protected apps may lose connectivity."
LangString ROUTA_PROCSVC_MANUAL ${LANG_SIMPCHINESE} "以后可以以管理员身份运行下面的命令删除服务和防护规则（它删不掉 routa-procsvc.exe 本身，之后手动删除 ProcessRouting 文件夹即可）："
LangString ROUTA_PROCSVC_MANUAL ${LANG_ENGLISH} "You can later run the following command as Administrator to remove the service and guard rules (then delete the ProcessRouting folder manually):"
LangString ROUTA_PROCSVC_RETRY_HINT ${LANG_SIMPCHINESE} "点“重试”再次以管理员身份删除；点“取消”继续卸载 Routa。"
LangString ROUTA_PROCSVC_RETRY_HINT ${LANG_ENGLISH} "Click Retry to try removing as Administrator again, or Cancel to continue uninstalling Routa."
!define ROUTA_PROCSVC_MANUAL_CMD "$\"${ROUTA_PROCSVC_DIR}\${ROUTA_PROCSVC_EXE}$\" --uninstall"

; 当前（安装程序所属）用户的 SID 放入 $R8；取不到或格式不对时为空。
; System::Store L 会恢复全部寄存器，所以结果先算在 $8，经栈带出来。
; 用 whoami 的完整路径，避免从安装程序所在目录（例如“下载”）运行同名程序。
!macro ROUTA_CURRENT_USER_SID
  System::Store S
  StrCpy $8 ""
  nsExec::ExecToStack '"$SYSDIR\whoami.exe" /user /fo csv /nh'
  Pop $0
  Pop $1
  ; 输出形如 "desktop\user","S-1-5-21-...-1001"。
  ; StrLoc 是宏，参数原样代入 Push "..."，所以引号要写成 $\"
  ${If} $0 = 0
    ${StrLoc} $2 $1 "$\"S-1-" ">"
    ${If} $2 != ""
      IntOp $2 $2 + 1
      StrCpy $1 $1 "" $2
      ${StrLoc} $2 $1 "$\"" ">"
      ${If} $2 != ""
        StrCpy $1 $1 $2
        ; "S-1-" 之后只能是数字和 "-"，且以数字结尾
        StrLen $3 $1
        StrCpy $4 4
        StrCpy $6 1
        ${If} $3 <= 4
          StrCpy $6 0
        ${EndIf}
        ${DoWhile} $4 < $3
          StrCpy $5 $1 1 $4
          ${If} $5 == "-"
            IntOp $7 $3 - 1
            ${IfThen} $4 = $7 ${|} StrCpy $6 0 ${|}
          ${Else}
            ${StrLoc} $7 "0123456789" $5 ">"
            ${IfThen} $7 == "" ${|} StrCpy $6 0 ${|}
          ${EndIf}
          IntOp $4 $4 + 1
        ${Loop}
        ${If} $6 = 1
          StrCpy $8 $1
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Push $8
  System::Store L
  Pop $R8
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Tauri 的 /UPDATE 会跳过旧卸载程序。旧包把三个组件放在应用目录的 procsvc 中。
  ; 只移除已知文件，空目录才删除；Program Files 中的已注册组件由服务安装命令处理。
  ${If} ${FileExists} "$INSTDIR\procsvc\*.*"
    Delete "$INSTDIR\procsvc\ProxyBridgeCore.dll"
    Delete "$INSTDIR\procsvc\WinDivert.dll"
    Delete "$INSTDIR\procsvc\WinDivert64.sys"
    RMDir "$INSTDIR\procsvc"
    ClearErrors
  ${EndIf}
  Push $R7
  Push $R8
  Push $R9
  Push $0
  !insertmacro ROUTA_CURRENT_USER_SID
  ${If} $R8 == ""
    DetailPrint "进程分流组件：无法取得当前用户的 SID，跳过注册服务"
  ${Else}
    ; 服务在运行、owner.sid 就是当前用户、已安装的文件与本次安装包里的完全一致：
    ; 不提权、不弹 UAC，直接跳过。--check-install 只读且不需要管理员；
    ; 任何非 0 退出码（包括无法运行）都走原有的提权安装。
    nsExec::Exec '"$INSTDIR\${ROUTA_PROCSVC_EXE}" --check-install --source "$INSTDIR" --owner-sid $R8'
    Pop $0
    ; nsExec 启动失败时返回 "error"，用数字比较会被当成 0，所以按字符串比较
    ${If} $0 == "0"
      DetailPrint "进程分流组件：已是最新，跳过注册"
    ${Else}
      DetailPrint "进程分流组件：注册服务（需要管理员权限）"
      StrCpy $R9 '--install --owner-sid $R8 --source "$INSTDIR"'
      !insertmacro ROUTA_PROCSVC_RUN_ELEVATED
    ${EndIf}
  ${EndIf}
  Pop $0
  Pop $R9
  Pop $R8
  Pop $R7
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; 安装程序覆盖安装（重新安装 / 升级 / 降级页选了“先卸载”）时，Tauri 模板
  ; （installer.nsi 的 PageLeaveReinstall，reinst_uninstall 分支）用
  ;   ExecWait '"<旧目录>\uninstall.exe" [/UPDATE] [/P] _?=<旧目录>'
  ; 原地运行旧卸载程序，随后马上重新安装。这时不能删除服务：--uninstall 会删掉全部 Routa
  ; WFP 过滤器（包括持久阻断），到重新安装的 UAC 之前（拒绝则一直）启用防泄漏的应用可能直连。
  ; 区分方法：用户正常卸载时 NSIS 卸载程序先把自己复制到 %TEMP%\~nsuX.tmp 再从那里运行，
  ; $EXEDIR 是临时目录；只有带 _?= 原地运行时 $EXEDIR 才等于 $INSTDIR（_?= 本身不出现在
  ; $CMDLINE 里，无法直接判断）。手工带 _?= 运行卸载程序同样会跳过，此时可在页面上“卸载组件”。
  ; /UPDATE（更新模式）同理跳过。
  ${If} $UpdateMode = 1
  ${OrIf} $EXEDIR == $INSTDIR
    DetailPrint "进程分流组件：覆盖安装，保留服务和防护规则"
  ${Else}
    Push $0
    Push $R7
    Push $R9
    ; 服务和组件目录都不存在（例如安装时拒绝了 UAC）就不必再弹 UAC
    nsExec::Exec '"$SYSDIR\sc.exe" query ${ROUTA_PROCSVC_SERVICE}'
    Pop $0
    ; 1060 = ERROR_SERVICE_DOES_NOT_EXIST
    ${If} $0 = 1060
    ${AndIfNot} ${FileExists} "${ROUTA_PROCSVC_DIR}\*.*"
      DetailPrint "进程分流组件：未安装，跳过"
    ${Else}
      ; 先确认 Routa 已退出（模板的检查，用户取消则中止卸载），再删除组件：
      ; 否则取消卸载后组件已经没了
      !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
      DetailPrint "进程分流组件：删除服务和防护规则（需要管理员权限）"
      ; 没删掉时不能悄悄留下服务和持久阻断：提示用户（可重试），静默卸载时写进日志。
      ; 取消则继续卸载 Routa。
      ${Do}
        StrCpy $R9 "--uninstall"
        !insertmacro ROUTA_PROCSVC_RUN_ELEVATED
        ${If} $R7 = 1
          ${ExitDo}
        ${EndIf}
        ${If} ${Silent}
          DetailPrint "$(ROUTA_PROCSVC_LEFTOVER)"
          DetailPrint "$(ROUTA_PROCSVC_MANUAL)"
          DetailPrint "${ROUTA_PROCSVC_MANUAL_CMD}"
          ${ExitDo}
        ${EndIf}
        ${IfNot} ${Cmd} `MessageBox MB_ICONEXCLAMATION|MB_RETRYCANCEL "$(ROUTA_PROCSVC_LEFTOVER)$\r$\n$\r$\n$(ROUTA_PROCSVC_MANUAL)$\r$\n$\r$\n${ROUTA_PROCSVC_MANUAL_CMD}$\r$\n$\r$\n$(ROUTA_PROCSVC_RETRY_HINT)" /SD IDCANCEL IDRETRY`
          ${ExitDo}
        ${EndIf}
      ${Loop}
    ${EndIf}
    Pop $R9
    Pop $R7
    Pop $0
  ${EndIf}
!macroend

; 通知用的 AppUserModelID（notify.rs 的 register_app_id 每次启动写入 HKCU）。
; 安装为当前用户模式，卸载程序以该用户身份运行，HKCU 就是写入时的那个用户。
; 覆盖安装时删掉也无妨：新版本启动时会重新写入。键名须与 tauri.conf.json 的 identifier 一致。
!define ROUTA_AUMID_KEY "Software\Classes\AppUserModelId\dev.routa"

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey HKCU "${ROUTA_AUMID_KEY}"
!macroend
