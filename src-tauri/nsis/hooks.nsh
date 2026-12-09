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
    DetailPrint "$(ROUTA_PROCSVC_RUN_ERR) ($3)"
  ${Else}
    System::Call '*$1(i, i, p, p, p, p, p, i, p, p, p, p, i, p, p.r4)'
    ${If} $4 = 0
      ; 没拿到进程句柄（例如由已有进程处理了请求），无法得知结果
      DetailPrint "$(ROUTA_PROCSVC_NO_HANDLE)"
    ${Else}
      System::Call 'kernel32::WaitForSingleObject(p r4, i -1)'
      System::Call 'kernel32::GetExitCodeProcess(p r4, *i.r5)'
      System::Call 'kernel32::CloseHandle(p r4)'
      ${If} $5 = 0
        DetailPrint "$(ROUTA_PROCSVC_EXEC_OK)"
        StrCpy $8 1
      ${Else}
        DetailPrint "$(ROUTA_PROCSVC_EXEC_FAIL) ($5)"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  System::Free $1
  Push $8
  System::Store L
  Pop $R7
!macroend

; 卸载时没能删除组件：说明残留了什么、怎样手动删除（支持全部 14 种语言）。
LangString ROUTA_PROCSVC_LEFTOVER ${LANG_ENGLISH} "Failed to remove the Process Routing component. The service and firewall guard rules may remain active, and leak-protected apps may lose connectivity."
LangString ROUTA_PROCSVC_LEFTOVER ${LANG_RUSSIAN} "Не удалось удалить компонент маршрутизации процессов. Служба и правила защиты брандмауэра могут остаться активными, а защищённые приложения — потерять доступ к сети."
LangString ROUTA_PROCSVC_LEFTOVER ${LANG_SIMPCHINESE} "进程分流组件未能删除。服务和防护规则可能仍在，启用防泄漏的应用可能无法联网。"
LangString ROUTA_PROCSVC_LEFTOVER ${LANG_FARSI} "حذف مؤلفه مسیریابی فرآیند انجام نشد. ممکن است سرویس و قوانین محافظت فایروال فعال بمانند و برنامه‌های دارای محافظت نشت ارتباط خود را از دست بدهند."
LangString ROUTA_PROCSVC_LEFTOVER ${LANG_TATAR} "Процесс юнәлтүе компонентын бетереп булмады. Хезмәт һәм саклау кагыйдәләре сакланырга мөмкин, ә агып чыгудан сакланган кушымталар челтәргә тоташа алмаска мөмкин."
LangString ROUTA_PROCSVC_LEFTOVER ${LANG_INDONESIAN} "Gagal menghapus komponen Perutean Proses. Layanan dan aturan penjaga firewall mungkin tetap aktif, sehingga aplikasi terlindung kebocoran dapat kehilangan koneksi."
LangString ROUTA_PROCSVC_LEFTOVER ${LANG_ARABIC} "فشلت إزالة مكوّن توجيه العمليات. قد تظل الخدمة وقواعد الحماية نشطة، وقد تفقد التطبيقات المحمية من التسرب الاتصال بالشبكة."
LangString ROUTA_PROCSVC_LEFTOVER ${LANG_KOREAN} "프로세스 라우팅 구성 요소를 제거하지 못했습니다. 서비스 및 방화벽 보호 규칙이 남아 유출 차단 앱의 연결이 끊길 수 있습니다."
LangString ROUTA_PROCSVC_LEFTOVER ${LANG_TURKISH} "İşlem Yönlendirme bileşeni kaldırılamadı. Hizmet ve güvenlik duvarı koruma kuralları etkin kalabilir; sızıntı korumalı uygulamalar bağlantısını kaybedebilir."
LangString ROUTA_PROCSVC_LEFTOVER ${LANG_GERMAN} "Die Komponente für das Prozess-Routing konnte nicht entfernt werden. Dienst und Firewall-Schutzregeln bleiben möglicherweise aktiv und geschützte Apps verlieren eventuell die Verbindung."
LangString ROUTA_PROCSVC_LEFTOVER ${LANG_SPANISH} "No se pudo eliminar el componente de Enrutamiento de procesos. Es posible que el servicio y las reglas de protección sigan activos y que las aplicaciones protegidas pierdan conexión."
LangString ROUTA_PROCSVC_LEFTOVER ${LANG_JAPANESE} "プロセスルーティングコンポーネントを削除できませんでした。サービスと保護ルールが残存し、リーク防止対象アプリが通信できなくなる場合があります。"
LangString ROUTA_PROCSVC_LEFTOVER ${LANG_TRADCHINESE} "處理程序分流元件未能移除。服務與防護規則可能仍在作用，啟用防外洩的應用程式可能無法連線。"
LangString ROUTA_PROCSVC_LEFTOVER ${LANG_PORTUGUESEBR} "Falha ao remover o componente de Roteamento de processos. O serviço e as regras de proteção podem permanecer ativos, e os aplicativos protegidos contra vazamento podem perder conexão."

LangString ROUTA_PROCSVC_MANUAL ${LANG_ENGLISH} "You can later run the following command as Administrator to remove the service and guard rules (then delete the ProcessRouting folder manually):"
LangString ROUTA_PROCSVC_MANUAL ${LANG_RUSSIAN} "Позже вы можете запустить следующую команду от имени администратора для удаления службы и правил защиты (а затем вручную удалить папку ProcessRouting):"
LangString ROUTA_PROCSVC_MANUAL ${LANG_SIMPCHINESE} "以后可以以管理员身份运行下面的命令删除服务和防护规则（它删不掉 routa-procsvc.exe 本身，之后手动删除 ProcessRouting 文件夹即可）："
LangString ROUTA_PROCSVC_MANUAL ${LANG_FARSI} "بعداً می‌توانید دستور زیر را به عنوان مدیر (Administrator) برای حذف سرویس و قوانین اجرا کنید (سپس پوشه ProcessRouting را دستی پاک کنید):"
LangString ROUTA_PROCSVC_MANUAL ${LANG_TATAR} "Соңрак хезмәтне һәм саклау кагыйдәләрен бетерү өчен администратор хокуклары белән түбәндәге команданы җибәрә аласыз (аннары ProcessRouting папкасын кулдан бетерегез):"
LangString ROUTA_PROCSVC_MANUAL ${LANG_INDONESIAN} "Anda dapat menjalankan perintah berikut nanti sebagai Administrator untuk menghapus layanan dan aturan penjaga (lalu hapus folder ProcessRouting secara manual):"
LangString ROUTA_PROCSVC_MANUAL ${LANG_ARABIC} "يمكنك لاحقاً تشغيل الأمر التالي كمسؤول لإزالة الخدمة وقواعد الحماية (ثم احذف مجلد ProcessRouting يدوياً):"
LangString ROUTA_PROCSVC_MANUAL ${LANG_KOREAN} "나중에 관리자 권한으로 다음 명령을 실행하여 서비스와 보호 규칙을 제거할 수 있습니다(이후 ProcessRouting 폴더를 수동으로 삭제하세요):"
LangString ROUTA_PROCSVC_MANUAL ${LANG_TURKISH} "Daha sonra hizmeti ve koruma kurallarını kaldırmak için aşağıdaki komutu Yönetici olarak çalıştırabilirsiniz (ardından ProcessRouting klasörünü el ile silin):"
LangString ROUTA_PROCSVC_MANUAL ${LANG_GERMAN} "Sie können später den folgenden Befehl als Administrator ausführen, um den Dienst und die Schutzregeln zu entfernen (und anschließend den Ordner ProcessRouting manuell löschen):"
LangString ROUTA_PROCSVC_MANUAL ${LANG_SPANISH} "Más adelante puede ejecutar el siguiente comando como Administrador para eliminar el servicio y las reglas de protección (y luego borrar manualmente la carpeta ProcessRouting):"
LangString ROUTA_PROCSVC_MANUAL ${LANG_JAPANESE} "後から管理者権限で以下のコマンドを実行し、サービスと保護ルールを削除できます（その後、ProcessRouting フォルダーを手動で削除してください）："
LangString ROUTA_PROCSVC_MANUAL ${LANG_TRADCHINESE} "之後您可以系統管理員身分執行下列指令來移除服務與防護規則（無法刪除 routa-procsvc.exe 本身，之後請手動刪除 ProcessRouting 資料夾）："
LangString ROUTA_PROCSVC_MANUAL ${LANG_PORTUGUESEBR} "Você pode executar o comando abaixo como Administrador posteriormente para remover o serviço e as regras de proteção (e depois excluir a pasta ProcessRouting manualmente):"

LangString ROUTA_PROCSVC_RETRY_HINT ${LANG_ENGLISH} "Click Retry to try removing as Administrator again, or Cancel to continue uninstalling Routa."
LangString ROUTA_PROCSVC_RETRY_HINT ${LANG_RUSSIAN} "Нажмите «Повтор», чтобы снова попытаться удалить от имени администратора, или «Отмена», чтобы продолжить удаление Routa."
LangString ROUTA_PROCSVC_RETRY_HINT ${LANG_SIMPCHINESE} "点“重试”再次以管理员身份删除；点“取消”继续卸载 Routa。"
LangString ROUTA_PROCSVC_RETRY_HINT ${LANG_FARSI} "برای تلاش مجدد حذف با دسترسی مدیر روی «تلاش مجدد» کلیک کنید، یا برای ادامه حذف نصب Routa روی «لغو» بزنید."
LangString ROUTA_PROCSVC_RETRY_HINT ${LANG_TATAR} "Администратор хокуклары белән кабат бетереп карау өчен «Кабатлау» төймәсенә, яки Routa бетерүне дәвам итү өчен «Баш тарту» төймәсенә басыгыз."
LangString ROUTA_PROCSVC_RETRY_HINT ${LANG_INDONESIAN} "Klik Coba Lagi untuk menghapus kembali sebagai Administrator, atau Batal untuk melanjutkan pencopotan pemasangan Routa."
LangString ROUTA_PROCSVC_RETRY_HINT ${LANG_ARABIC} "انقر على «إعادة المحاولة» لمحاولة الإزالة كمسؤول مرة أخرى، أو «إلغاء» لمتابعة إلغاء تثبيت Routa."
LangString ROUTA_PROCSVC_RETRY_HINT ${LANG_KOREAN} "관리자 권한으로 다시 제거하려면 '다시 시도'를, Routa 제거를 계속하려면 '취소'를 클릭하세요."
LangString ROUTA_PROCSVC_RETRY_HINT ${LANG_TURKISH} "Yönetici olarak kaldırmayı yeniden denemek için Yeniden Dene'ye, Routa'yı kaldırmaya devam etmek için İptal'e tıklayın."
LangString ROUTA_PROCSVC_RETRY_HINT ${LANG_GERMAN} "Klicken Sie auf „Wiederholen“, um die Entfernung erneut als Administrator zu versuchen, oder auf „Abbrechen“, um die Deinstallation von Routa fortzusetzen."
LangString ROUTA_PROCSVC_RETRY_HINT ${LANG_SPANISH} "Haga clic en Reintentar para intentar quitarlo nuevamente como Administrador, o en Cancelar para continuar desinstalando Routa."
LangString ROUTA_PROCSVC_RETRY_HINT ${LANG_JAPANESE} "管理者として削除を再試行するには「再試行」、Routa のアンインストールを続行するには「キャンセル」をクリックしてください。"
LangString ROUTA_PROCSVC_RETRY_HINT ${LANG_TRADCHINESE} "按一下「重試」再次以系統管理員身分移除；按一下「取消」繼續解除安裝 Routa。"
LangString ROUTA_PROCSVC_RETRY_HINT ${LANG_PORTUGUESEBR} "Clique em Tentar novamente para tentar remover como Administrador de novo, ou em Cancelar para continuar desinstalando o Routa."

LangString ROUTA_PROCSVC_RUN_ERR ${LANG_ENGLISH} "Process Routing: unable to run ${ROUTA_PROCSVC_EXE} as Administrator, skipped"
LangString ROUTA_PROCSVC_RUN_ERR ${LANG_RUSSIAN} "Маршрутизация процессов: не удалось запустить ${ROUTA_PROCSVC_EXE} от имени администратора, пропущено"
LangString ROUTA_PROCSVC_RUN_ERR ${LANG_SIMPCHINESE} "进程分流组件：无法以管理员身份运行 ${ROUTA_PROCSVC_EXE}，已跳过"
LangString ROUTA_PROCSVC_RUN_ERR ${LANG_FARSI} "مسیریابی فرآیند: اجرای ${ROUTA_PROCSVC_EXE} با دسترسی مدیر ممکن نشد، رد شد"
LangString ROUTA_PROCSVC_RUN_ERR ${LANG_TATAR} "Процесс юнәлтүе: ${ROUTA_PROCSVC_EXE} администратор хокуклары белән җибәреп булмады, калдырылды"
LangString ROUTA_PROCSVC_RUN_ERR ${LANG_INDONESIAN} "Perutean Proses: gagal menjalankan ${ROUTA_PROCSVC_EXE} sebagai Administrator, dilewati"
LangString ROUTA_PROCSVC_RUN_ERR ${LANG_ARABIC} "توجيه العمليات: تعذر تشغيل ${ROUTA_PROCSVC_EXE} كمسؤول، تم التخطي"
LangString ROUTA_PROCSVC_RUN_ERR ${LANG_KOREAN} "프로세스 라우팅: 관리자 권한으로 ${ROUTA_PROCSVC_EXE}을(를) 실행할 수 없어 건너뜀"
LangString ROUTA_PROCSVC_RUN_ERR ${LANG_TURKISH} "İşlem Yönlendirme: ${ROUTA_PROCSVC_EXE} Yönetici olarak çalıştırılamadı, atlandı"
LangString ROUTA_PROCSVC_RUN_ERR ${LANG_GERMAN} "Prozess-Routing: ${ROUTA_PROCSVC_EXE} konnte nicht als Administrator ausgeführt werden, übersprungen"
LangString ROUTA_PROCSVC_RUN_ERR ${LANG_SPANISH} "Enrutamiento de procesos: no se pudo ejecutar ${ROUTA_PROCSVC_EXE} como Administrador, omitido"
LangString ROUTA_PROCSVC_RUN_ERR ${LANG_JAPANESE} "プロセスルーティング：管理者として ${ROUTA_PROCSVC_EXE} を実行できないためスキップしました"
LangString ROUTA_PROCSVC_RUN_ERR ${LANG_TRADCHINESE} "處理程序分流元件：無法以系統管理員身分執行 ${ROUTA_PROCSVC_EXE}，已略過"
LangString ROUTA_PROCSVC_RUN_ERR ${LANG_PORTUGUESEBR} "Roteamento de processos: não foi possível executar ${ROUTA_PROCSVC_EXE} como Administrador, ignorado"

LangString ROUTA_PROCSVC_NO_HANDLE ${LANG_ENGLISH} "Process Routing: ${ROUTA_PROCSVC_EXE} started, but exit status unavailable"
LangString ROUTA_PROCSVC_NO_HANDLE ${LANG_RUSSIAN} "Маршрутизация процессов: ${ROUTA_PROCSVC_EXE} запущен, но результат выполнения неизвестен"
LangString ROUTA_PROCSVC_NO_HANDLE ${LANG_SIMPCHINESE} "进程分流组件：${ROUTA_PROCSVC_EXE} 已启动，但无法得知执行结果"
LangString ROUTA_PROCSVC_NO_HANDLE ${LANG_FARSI} "مسیریابی فرآیند: ${ROUTA_PROCSVC_EXE} اجرا شد، اما نتیجه اجرا در دسترس نیست"
LangString ROUTA_PROCSVC_NO_HANDLE ${LANG_TATAR} "Процесс юнәлтүе: ${ROUTA_PROCSVC_EXE} эшләтеп җибәрелде, ләкин нәтиҗәсе билгесез"
LangString ROUTA_PROCSVC_NO_HANDLE ${LANG_INDONESIAN} "Perutean Proses: ${ROUTA_PROCSVC_EXE} dijalankan, tetapi status keluar tidak tersedia"
LangString ROUTA_PROCSVC_NO_HANDLE ${LANG_ARABIC} "توجيه العمليات: بدأ تشغيل ${ROUTA_PROCSVC_EXE}، لكن النتيجة غير متاحة"
LangString ROUTA_PROCSVC_NO_HANDLE ${LANG_KOREAN} "프로세스 라우팅: ${ROUTA_PROCSVC_EXE}이(가) 시작되었지만 실행 결과를 확인할 수 없음"
LangString ROUTA_PROCSVC_NO_HANDLE ${LANG_TURKISH} "İşlem Yönlendirme: ${ROUTA_PROCSVC_EXE} başlatıldı, ancak çıkış durumu alınamadı"
LangString ROUTA_PROCSVC_NO_HANDLE ${LANG_GERMAN} "Prozess-Routing: ${ROUTA_PROCSVC_EXE} gestartet, aber Exit-Status nicht verfügbar"
LangString ROUTA_PROCSVC_NO_HANDLE ${LANG_SPANISH} "Enrutamiento de procesos: se inició ${ROUTA_PROCSVC_EXE}, pero no se conoce el resultado"
LangString ROUTA_PROCSVC_NO_HANDLE ${LANG_JAPANESE} "プロセスルーティング：${ROUTA_PROCSVC_EXE} は起動しましたが、終了結果を取得できませんでした"
LangString ROUTA_PROCSVC_NO_HANDLE ${LANG_TRADCHINESE} "處理程序分流元件：${ROUTA_PROCSVC_EXE} 已啟動，但無法得知執行結果"
LangString ROUTA_PROCSVC_NO_HANDLE ${LANG_PORTUGUESEBR} "Roteamento de processos: ${ROUTA_PROCSVC_EXE} foi iniciado, mas o resultado não está disponível"

LangString ROUTA_PROCSVC_EXEC_OK ${LANG_ENGLISH} "Process Routing: ${ROUTA_PROCSVC_EXE} succeeded"
LangString ROUTA_PROCSVC_EXEC_OK ${LANG_RUSSIAN} "Маршрутизация процессов: ${ROUTA_PROCSVC_EXE} выполнен успешно"
LangString ROUTA_PROCSVC_EXEC_OK ${LANG_SIMPCHINESE} "进程分流组件：${ROUTA_PROCSVC_EXE} 执行成功"
LangString ROUTA_PROCSVC_EXEC_OK ${LANG_FARSI} "مسیریابی فرآیند: ${ROUTA_PROCSVC_EXE} با موفقیت اجرا شد"
LangString ROUTA_PROCSVC_EXEC_OK ${LANG_TATAR} "Процесс юнәлтүе: ${ROUTA_PROCSVC_EXE} уңышлы башкарылды"
LangString ROUTA_PROCSVC_EXEC_OK ${LANG_INDONESIAN} "Perutean Proses: ${ROUTA_PROCSVC_EXE} berhasil"
LangString ROUTA_PROCSVC_EXEC_OK ${LANG_ARABIC} "توجيه العمليات: نجح تنفيذ ${ROUTA_PROCSVC_EXE}"
LangString ROUTA_PROCSVC_EXEC_OK ${LANG_KOREAN} "프로세스 라우팅: ${ROUTA_PROCSVC_EXE} 실행 성공"
LangString ROUTA_PROCSVC_EXEC_OK ${LANG_TURKISH} "İşlem Yönlendirme: ${ROUTA_PROCSVC_EXE} başarıyla tamamlandı"
LangString ROUTA_PROCSVC_EXEC_OK ${LANG_GERMAN} "Prozess-Routing: ${ROUTA_PROCSVC_EXE} erfolgreich ausgeführt"
LangString ROUTA_PROCSVC_EXEC_OK ${LANG_SPANISH} "Enrutamiento de procesos: ${ROUTA_PROCSVC_EXE} completado correctamente"
LangString ROUTA_PROCSVC_EXEC_OK ${LANG_JAPANESE} "プロセスルーティング：${ROUTA_PROCSVC_EXE} が成功しました"
LangString ROUTA_PROCSVC_EXEC_OK ${LANG_TRADCHINESE} "處理程序分流元件：${ROUTA_PROCSVC_EXE} 執行成功"
LangString ROUTA_PROCSVC_EXEC_OK ${LANG_PORTUGUESEBR} "Roteamento de processos: ${ROUTA_PROCSVC_EXE} executado com sucesso"

LangString ROUTA_PROCSVC_EXEC_FAIL ${LANG_ENGLISH} "Process Routing: ${ROUTA_PROCSVC_EXE} failed, skipped"
LangString ROUTA_PROCSVC_EXEC_FAIL ${LANG_RUSSIAN} "Маршрутизация процессов: сбой ${ROUTA_PROCSVC_EXE}, пропущено"
LangString ROUTA_PROCSVC_EXEC_FAIL ${LANG_SIMPCHINESE} "进程分流组件：${ROUTA_PROCSVC_EXE} 执行失败，已跳过"
LangString ROUTA_PROCSVC_EXEC_FAIL ${LANG_FARSI} "مسیریابی فرآیند: اجرای ${ROUTA_PROCSVC_EXE} ناموفق بود، رد شد"
LangString ROUTA_PROCSVC_EXEC_FAIL ${LANG_TATAR} "Процесс юнәлтүе: ${ROUTA_PROCSVC_EXE} уңышсыз тәмамланды, калдырылды"
LangString ROUTA_PROCSVC_EXEC_FAIL ${LANG_INDONESIAN} "Perutean Proses: ${ROUTA_PROCSVC_EXE} gagal, dilewati"
LangString ROUTA_PROCSVC_EXEC_FAIL ${LANG_ARABIC} "توجيه العمليات: فشل ${ROUTA_PROCSVC_EXE}، تم التخطي"
LangString ROUTA_PROCSVC_EXEC_FAIL ${LANG_KOREAN} "프로세스 라우팅: ${ROUTA_PROCSVC_EXE} 실행 실패, 건너뜀"
LangString ROUTA_PROCSVC_EXEC_FAIL ${LANG_TURKISH} "İşlem Yönlendirme: ${ROUTA_PROCSVC_EXE} başarısız oldu, atlandı"
LangString ROUTA_PROCSVC_EXEC_FAIL ${LANG_GERMAN} "Prozess-Routing: ${ROUTA_PROCSVC_EXE} fehlgeschlagen, übersprungen"
LangString ROUTA_PROCSVC_EXEC_FAIL ${LANG_SPANISH} "Enrutamiento de procesos: error en ${ROUTA_PROCSVC_EXE}, omitido"
LangString ROUTA_PROCSVC_EXEC_FAIL ${LANG_JAPANESE} "プロセスルーティング：${ROUTA_PROCSVC_EXE} が失敗したためスキップしました"
LangString ROUTA_PROCSVC_EXEC_FAIL ${LANG_TRADCHINESE} "處理程序分流元件：${ROUTA_PROCSVC_EXE} 執行失敗，已略過"
LangString ROUTA_PROCSVC_EXEC_FAIL ${LANG_PORTUGUESEBR} "Roteamento de processos: falha ao executar ${ROUTA_PROCSVC_EXE}, ignorado"

LangString ROUTA_PROCSVC_NO_SID ${LANG_ENGLISH} "Process Routing: unable to obtain current user SID, skipping service registration"
LangString ROUTA_PROCSVC_NO_SID ${LANG_RUSSIAN} "Маршрутизация процессов: не удалось получить SID текущего пользователя, регистрация службы пропущена"
LangString ROUTA_PROCSVC_NO_SID ${LANG_SIMPCHINESE} "进程分流组件：无法取得当前用户的 SID，跳过注册服务"
LangString ROUTA_PROCSVC_NO_SID ${LANG_FARSI} "مسیریابی فرآیند: دریافت SID کاربر فعلی ممکن نشد، ثبت سرویس رد شد"
LangString ROUTA_PROCSVC_NO_SID ${LANG_TATAR} "Процесс юнәлтүе: хәзерге кулланучының SID алынмады, хезмәтне теркәү калдырылды"
LangString ROUTA_PROCSVC_NO_SID ${LANG_INDONESIAN} "Perutean Proses: gagal mendapatkan SID pengguna saat ini, melewati pendaftaran layanan"
LangString ROUTA_PROCSVC_NO_SID ${LANG_ARABIC} "توجيه العمليات: تعذر الحصول على SID للمستخدم الحالي، تم تخطي تسجيل الخدمة"
LangString ROUTA_PROCSVC_NO_SID ${LANG_KOREAN} "프로세스 라우팅: 현재 사용자 SID를 가져올 수 없어 서비스 등록을 건너뜀"
LangString ROUTA_PROCSVC_NO_SID ${LANG_TURKISH} "İşlem Yönlendirme: geçerli kullanıcı SID bilgisi alınamadı, hizmet kaydı atlandı"
LangString ROUTA_PROCSVC_NO_SID ${LANG_GERMAN} "Prozess-Routing: Aktuelle Benutzer-SID konnte nicht ermittelt werden, Dienstregistrierung übersprungen"
LangString ROUTA_PROCSVC_NO_SID ${LANG_SPANISH} "Enrutamiento de procesos: no se pudo obtener el SID del usuario actual, omitiendo registro del servicio"
LangString ROUTA_PROCSVC_NO_SID ${LANG_JAPANESE} "プロセスルーティング：現在のユーザーの SID を取得できないためサービス登録をスキップしました"
LangString ROUTA_PROCSVC_NO_SID ${LANG_TRADCHINESE} "處理程序分流元件：無法取得目前使用者的 SID，略過註冊服務"
LangString ROUTA_PROCSVC_NO_SID ${LANG_PORTUGUESEBR} "Roteamento de processos: não foi possível obter o SID do usuário atual, ignorando registro do serviço"

LangString ROUTA_PROCSVC_UP_TO_DATE ${LANG_ENGLISH} "Process Routing: already up to date, skipping registration"
LangString ROUTA_PROCSVC_UP_TO_DATE ${LANG_RUSSIAN} "Маршрутизация процессов: уже актуально, регистрация пропущена"
LangString ROUTA_PROCSVC_UP_TO_DATE ${LANG_SIMPCHINESE} "进程分流组件：已是最新，跳过注册"
LangString ROUTA_PROCSVC_UP_TO_DATE ${LANG_FARSI} "مسیریابی فرآیند: به‌روز است، ثبت سرویس رد شد"
LangString ROUTA_PROCSVC_UP_TO_DATE ${LANG_TATAR} "Процесс юнәлтүе: инде яңартылган, теркәү калдырылды"
LangString ROUTA_PROCSVC_UP_TO_DATE ${LANG_INDONESIAN} "Perutean Proses: sudah versi terbaru, melewati pendaftaran"
LangString ROUTA_PROCSVC_UP_TO_DATE ${LANG_ARABIC} "توجيه العمليات: محدّث بالفعل، تم تخطي التسجيل"
LangString ROUTA_PROCSVC_UP_TO_DATE ${LANG_KOREAN} "프로세스 라우팅: 이미 최신 상태이므로 등록을 건너뜀"
LangString ROUTA_PROCSVC_UP_TO_DATE ${LANG_TURKISH} "İşlem Yönlendirme: zaten güncel, kayıt atlandı"
LangString ROUTA_PROCSVC_UP_TO_DATE ${LANG_GERMAN} "Prozess-Routing: Bereits aktuell, Registrierung übersprungen"
LangString ROUTA_PROCSVC_UP_TO_DATE ${LANG_SPANISH} "Enrutamiento de procesos: ya está actualizado, omitiendo registro"
LangString ROUTA_PROCSVC_UP_TO_DATE ${LANG_JAPANESE} "プロセスルーティング：既に最新のため登録をスキップしました"
LangString ROUTA_PROCSVC_UP_TO_DATE ${LANG_TRADCHINESE} "處理程序分流元件：已是最新，略過註冊"
LangString ROUTA_PROCSVC_UP_TO_DATE ${LANG_PORTUGUESEBR} "Roteamento de processos: já está atualizado, ignorando registro"

LangString ROUTA_PROCSVC_REGISTERING ${LANG_ENGLISH} "Process Routing: registering service (Administrator privileges required)"
LangString ROUTA_PROCSVC_REGISTERING ${LANG_RUSSIAN} "Маршрутизация процессов: регистрация службы (требуются права администратора)"
LangString ROUTA_PROCSVC_REGISTERING ${LANG_SIMPCHINESE} "进程分流组件：注册服务（需要管理员权限）"
LangString ROUTA_PROCSVC_REGISTERING ${LANG_FARSI} "مسیریابی فرآیند: در حال ثبت سرویس (نیازمند دسترسی مدیر)"
LangString ROUTA_PROCSVC_REGISTERING ${LANG_TATAR} "Процесс юнәлтүе: хезмәт теркәлә (администратор хокуклары кирәк)"
LangString ROUTA_PROCSVC_REGISTERING ${LANG_INDONESIAN} "Perutean Proses: mendaftarkan layanan (memerlukan hak Administrator)"
LangString ROUTA_PROCSVC_REGISTERING ${LANG_ARABIC} "توجيه العمليات: جارٍ تسجيل الخدمة (تتطلب صلاحيات المسؤول)"
LangString ROUTA_PROCSVC_REGISTERING ${LANG_KOREAN} "프로세스 라우팅: 서비스 등록 중 (관리자 권한 필요)"
LangString ROUTA_PROCSVC_REGISTERING ${LANG_TURKISH} "İşlem Yönlendirme: hizmet kaydediliyor (Yönetici ayrıcalıkları gerekli)"
LangString ROUTA_PROCSVC_REGISTERING ${LANG_GERMAN} "Prozess-Routing: Dienst wird registriert (Administratorrechte erforderlich)"
LangString ROUTA_PROCSVC_REGISTERING ${LANG_SPANISH} "Enrutamiento de procesos: registrando servicio (requiere privilegios de Administrador)"
LangString ROUTA_PROCSVC_REGISTERING ${LANG_JAPANESE} "プロセスルーティング：サービスを登録中（管理者権限が必要です）"
LangString ROUTA_PROCSVC_REGISTERING ${LANG_TRADCHINESE} "處理程序分流元件：註冊服務（需要系統管理員權限）"
LangString ROUTA_PROCSVC_REGISTERING ${LANG_PORTUGUESEBR} "Roteamento de processos: registrando serviço (privilégios de Administrador necessários)"

LangString ROUTA_PROCSVC_KEEP ${LANG_ENGLISH} "Process Routing: overwrite install, preserving service and guard rules"
LangString ROUTA_PROCSVC_KEEP ${LANG_RUSSIAN} "Маршрутизация процессов: установка поверх, сохранение службы и правил защиты"
LangString ROUTA_PROCSVC_KEEP ${LANG_SIMPCHINESE} "进程分流组件：覆盖安装，保留服务和防护规则"
LangString ROUTA_PROCSVC_KEEP ${LANG_FARSI} "مسیریابی فرآیند: نصب جایگزین، نگهداری سرویس و قوانین محافظت"
LangString ROUTA_PROCSVC_KEEP ${LANG_TATAR} "Процесс юнәлтүе: өстенә урнаштыру, хезмәт һәм саклау кагыйдәләре саклана"
LangString ROUTA_PROCSVC_KEEP ${LANG_INDONESIAN} "Perutean Proses: pemasangan timpa, mempertahankan layanan dan aturan penjaga"
LangString ROUTA_PROCSVC_KEEP ${LANG_ARABIC} "توجيه العمليات: تثبيت استبدالي، مع الاحتفاظ بالخدمة وقواعد الحماية"
LangString ROUTA_PROCSVC_KEEP ${LANG_KOREAN} "프로세스 라우팅: 덮어쓰기 설치 중 서비스 및 보호 규칙 유지"
LangString ROUTA_PROCSVC_KEEP ${LANG_TURKISH} "İşlem Yönlendirme: üzerine kurulum, hizmet ve koruma kuralları korunuyor"
LangString ROUTA_PROCSVC_KEEP ${LANG_GERMAN} "Prozess-Routing: Überschreibende Installation, Dienst und Schutzregeln bleiben erhalten"
LangString ROUTA_PROCSVC_KEEP ${LANG_SPANISH} "Enrutamiento de procesos: instalación sobre existente, conservando el servicio y las reglas"
LangString ROUTA_PROCSVC_KEEP ${LANG_JAPANESE} "プロセスルーティング：上書きインストールのため、サービスと保護ルールを保持します"
LangString ROUTA_PROCSVC_KEEP ${LANG_TRADCHINESE} "處理程序分流元件：覆蓋安裝，保留服務與防護規則"
LangString ROUTA_PROCSVC_KEEP ${LANG_PORTUGUESEBR} "Roteamento de processos: instalação sobreposta, mantendo serviço e regras de proteção"

LangString ROUTA_PROCSVC_NOT_INSTALLED ${LANG_ENGLISH} "Process Routing: not installed, skipped"
LangString ROUTA_PROCSVC_NOT_INSTALLED ${LANG_RUSSIAN} "Маршрутизация процессов: не установлено, пропущено"
LangString ROUTA_PROCSVC_NOT_INSTALLED ${LANG_SIMPCHINESE} "进程分流组件：未安装，跳过"
LangString ROUTA_PROCSVC_NOT_INSTALLED ${LANG_FARSI} "مسیریابی فرآیند: نصب نشده است، رد شد"
LangString ROUTA_PROCSVC_NOT_INSTALLED ${LANG_TATAR} "Процесс юнәлтүе: урнаштырылмаган, калдырылды"
LangString ROUTA_PROCSVC_NOT_INSTALLED ${LANG_INDONESIAN} "Perutean Proses: tidak terpasang, dilewati"
LangString ROUTA_PROCSVC_NOT_INSTALLED ${LANG_ARABIC} "توجيه العمليات: غير مثبّت، تم التخطي"
LangString ROUTA_PROCSVC_NOT_INSTALLED ${LANG_KOREAN} "프로세스 라우팅: 설치되지 않음, 건너뜀"
LangString ROUTA_PROCSVC_NOT_INSTALLED ${LANG_TURKISH} "İşlem Yönlendirme: kurulu değil, atlandı"
LangString ROUTA_PROCSVC_NOT_INSTALLED ${LANG_GERMAN} "Prozess-Routing: Nicht installiert, übersprungen"
LangString ROUTA_PROCSVC_NOT_INSTALLED ${LANG_SPANISH} "Enrutamiento de procesos: no instalado, omitido"
LangString ROUTA_PROCSVC_NOT_INSTALLED ${LANG_JAPANESE} "プロセスルーティング：未インストールのためスキップしました"
LangString ROUTA_PROCSVC_NOT_INSTALLED ${LANG_TRADCHINESE} "處理程序分流元件：尚未安裝，略過"
LangString ROUTA_PROCSVC_NOT_INSTALLED ${LANG_PORTUGUESEBR} "Roteamento de processos: não instalado, ignorado"

LangString ROUTA_PROCSVC_REMOVING ${LANG_ENGLISH} "Process Routing: removing service and guard rules (Administrator privileges required)"
LangString ROUTA_PROCSVC_REMOVING ${LANG_RUSSIAN} "Маршрутизация процессов: удаление службы и правил защиты (требуются права администратора)"
LangString ROUTA_PROCSVC_REMOVING ${LANG_SIMPCHINESE} "进程分流组件：删除服务和防护规则（需要管理员权限）"
LangString ROUTA_PROCSVC_REMOVING ${LANG_FARSI} "مسیریابی فرآیند: در حال حذف سرویس و قوانین محافظت (نیازمند دسترسی مدیر)"
LangString ROUTA_PROCSVC_REMOVING ${LANG_TATAR} "Процесс юнәлтүе: хезмәт һәм саклау кагыйдәләре бетерелә (администратор хокуклары кирәк)"
LangString ROUTA_PROCSVC_REMOVING ${LANG_INDONESIAN} "Perutean Proses: menghapus layanan dan aturan penjaga (memerlukan hak Administrator)"
LangString ROUTA_PROCSVC_REMOVING ${LANG_ARABIC} "توجيه العمليات: جارٍ إزالة الخدمة وقواعد الحماية (تتطلب صلاحيات المسؤول)"
LangString ROUTA_PROCSVC_REMOVING ${LANG_KOREAN} "프로세스 라우팅: 서비스 및 보호 규칙 제거 중 (관리자 권한 필요)"
LangString ROUTA_PROCSVC_REMOVING ${LANG_TURKISH} "İşlem Yönlendirme: hizmet ve koruma kuralları kaldırılıyor (Yönetici ayrıcalıkları gerekli)"
LangString ROUTA_PROCSVC_REMOVING ${LANG_GERMAN} "Prozess-Routing: Dienst und Schutzregeln werden entfernt (Administratorrechte erforderlich)"
LangString ROUTA_PROCSVC_REMOVING ${LANG_SPANISH} "Enrutamiento de procesos: eliminando servicio y reglas (requiere privilegios de Administrador)"
LangString ROUTA_PROCSVC_REMOVING ${LANG_JAPANESE} "プロセスルーティング：サービスと保護ルールを削除中（管理者権限が必要です）"
LangString ROUTA_PROCSVC_REMOVING ${LANG_TRADCHINESE} "處理程序分流元件：移除服務與防護規則（需要系統管理員權限）"
LangString ROUTA_PROCSVC_REMOVING ${LANG_PORTUGUESEBR} "Roteamento de processos: removendo serviço e regras de proteção (privilégios de Administrador necessários)"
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
    DetailPrint "$(ROUTA_PROCSVC_NO_SID)"
  ${Else}
    ; 服务在运行、owner.sid 就是当前用户、已安装的文件与本次安装包里的完全一致：
    ; 不提权、不弹 UAC，直接跳过。--check-install 只读且不需要管理员；
    ; 任何非 0 退出码（包括无法运行）都走原有的提权安装。
    nsExec::Exec '"$INSTDIR\${ROUTA_PROCSVC_EXE}" --check-install --source "$INSTDIR" --owner-sid $R8'
    Pop $0
    ; nsExec 启动失败时返回 "error"，用数字比较会被当成 0，所以按字符串比较
    ${If} $0 == "0"
      DetailPrint "$(ROUTA_PROCSVC_UP_TO_DATE)"
    ${Else}
      DetailPrint "$(ROUTA_PROCSVC_REGISTERING)"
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
    DetailPrint "$(ROUTA_PROCSVC_KEEP)"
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
      DetailPrint "$(ROUTA_PROCSVC_NOT_INSTALLED)"
    ${Else}
      ; 先确认 Routa 已退出（模板的检查，用户取消则中止卸载），再删除组件：
      ; 否则取消卸载后组件已经没了
      !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
      DetailPrint "$(ROUTA_PROCSVC_REMOVING)"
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
