use super::normalize::normalize_exe_path;
use super::types::*;
pub use routa_procsvc_proto::ExePathProblem;

#[derive(serde::Serialize, Clone, Copy, Debug, PartialEq, Eq, specta::Type)]
pub enum DuplicateKind {
    ManualNode,
    NodeGroup,
    Subscription,
    Exit,
    ExitOrSubscription,
    Listener,
}

#[derive(serde::Serialize, Clone, Debug, PartialEq, Eq, specta::Type)]
pub enum PortConflictTarget {
    Controller,
    Listener(String),
}

#[derive(serde::Serialize, Clone, Copy, Debug, PartialEq, Eq, specta::Type)]
pub enum NameProblem {
    Empty,
    ReservedDoubleUnderscore,
    ContainsSlash,
    ReservedManualPrefix,
    ReservedMihomoBuiltin,
    InvalidGroupId,
    DuplicateGroupId,
    DirectFaultPolicyMustBeDirect,
    AppRuleEditInAppsPage,
}

impl NameProblem {
    pub fn message_in(self, lang: routa_procsvc_proto::ResolvedLanguage) -> &'static str {
        use routa_procsvc_proto::ResolvedLanguage::*;
        match (lang, self) {
            (ZhCn, Self::Empty) => "名称不能为空",
            (ZhCn, Self::ReservedDoubleUnderscore) => "名称不能以 \"__\" 开头（保留给内部使用）",
            (ZhCn, Self::ContainsSlash) => "名称不能包含 \"/\"",
            (ZhCn, Self::ReservedManualPrefix) => "「手动」保留给手动节点",
            (ZhCn, Self::ReservedMihomoBuiltin) => "与 mihomo 内置名称冲突",
            (ZhCn, Self::InvalidGroupId) => "分组 id 无效",
            (ZhCn, Self::DuplicateGroupId) => "分组 id 重复",
            (ZhCn, Self::DirectFaultPolicyMustBeDirect) => "直连目标的故障策略必须为直连",
            (ZhCn, Self::AppRuleEditInAppsPage) => "应用的规则请在应用页修改",

            (ZhTw, Self::Empty) => "名稱不能為空",
            (ZhTw, Self::ReservedDoubleUnderscore) => "名稱不能以 \"__\" 開頭（保留給內部使用）",
            (ZhTw, Self::ContainsSlash) => "名稱不能包含 \"/\"",
            (ZhTw, Self::ReservedManualPrefix) => "「手动」保留給手動節點",
            (ZhTw, Self::ReservedMihomoBuiltin) => "與 mihomo 內建名稱衝突",
            (ZhTw, Self::InvalidGroupId) => "群組 ID 無效",
            (ZhTw, Self::DuplicateGroupId) => "群組 ID 重複",
            (ZhTw, Self::DirectFaultPolicyMustBeDirect) => "直連目標的故障原則必須為直連",
            (ZhTw, Self::AppRuleEditInAppsPage) => "應用程式的規則請在應用程式頁修改",

            (EnUs, Self::Empty) => "Name cannot be empty",
            (EnUs, Self::ReservedDoubleUnderscore) => "Name cannot start with \"__\" (reserved)",
            (EnUs, Self::ContainsSlash) => "Name cannot contain \"/\"",
            (EnUs, Self::ReservedManualPrefix) => "\"手动\" is reserved for manual nodes",
            (EnUs, Self::ReservedMihomoBuiltin) => "Conflicts with a built-in mihomo name",
            (EnUs, Self::InvalidGroupId) => "Invalid group ID",
            (EnUs, Self::DuplicateGroupId) => "Duplicate group ID",
            (EnUs, Self::DirectFaultPolicyMustBeDirect) => "Fault policy for a direct target must be Direct",
            (EnUs, Self::AppRuleEditInAppsPage) => "Please edit app rules on the Apps page",

            (RuRu, Self::Empty) => "Имя не может быть пустым",
            (RuRu, Self::ReservedDoubleUnderscore) => "Имя не может начинаться с \"__\" (зарезервировано)",
            (RuRu, Self::ContainsSlash) => "Имя не может содержать \"/\"",
            (RuRu, Self::ReservedManualPrefix) => "\"手动\" зарезервировано для ручных узлов",
            (RuRu, Self::ReservedMihomoBuiltin) => "Конфликт со встроенным именем mihomo",
            (RuRu, Self::InvalidGroupId) => "Недопустимый ID группы",
            (RuRu, Self::DuplicateGroupId) => "Повторяющийся ID группы",
            (RuRu, Self::DirectFaultPolicyMustBeDirect) => "Политика сбоя для прямого соединения должна быть «Прямо»",
            (RuRu, Self::AppRuleEditInAppsPage) => "Изменяйте правила приложений на странице «Приложения»",

            (FaIr, Self::Empty) => "نام نمی‌تواند خالی باشد",
            (FaIr, Self::ReservedDoubleUnderscore) => "نام نمی‌تواند با \"__\" شروع شود (رزرو شده)",
            (FaIr, Self::ContainsSlash) => "نام نمی‌تواند شامل \"/\" باشد",
            (FaIr, Self::ReservedManualPrefix) => "عبارت \"手动\" برای گره‌های دستی رزرو شده است",
            (FaIr, Self::ReservedMihomoBuiltin) => "تداخل با نام داخلی mihomo",
            (FaIr, Self::InvalidGroupId) => "شناسه گروه نامعتبر است",
            (FaIr, Self::DuplicateGroupId) => "شناسه گروه تکراری است",
            (FaIr, Self::DirectFaultPolicyMustBeDirect) => "سیاست خطا برای هدف مستقیم باید «مستقیم» باشد",
            (FaIr, Self::AppRuleEditInAppsPage) => "لطفاً قوانین برنامه را در صفحه برنامه‌ها ویرایش کنید",

            (TtRu, Self::Empty) => "Исем буш була алмый",
            (TtRu, Self::ReservedDoubleUnderscore) => "Исем \"__\" белән башлана алмый (резервланган)",
            (TtRu, Self::ContainsSlash) => "Исемдә \"/\" булырга тиеш түгел",
            (TtRu, Self::ReservedManualPrefix) => "\"手动\" кулдан өстәлгән төеннәр өчен резервланган",
            (TtRu, Self::ReservedMihomoBuiltin) => "mihomo эчке исеме белән каршылык",
            (TtRu, Self::InvalidGroupId) => "Төркем ID-сы дөрес түгел",
            (TtRu, Self::DuplicateGroupId) => "Кабатланган төркем ID-сы",
            (TtRu, Self::DirectFaultPolicyMustBeDirect) => "Туры максат өчен хата сәясәте «Туры» булырга тиеш",
            (TtRu, Self::AppRuleEditInAppsPage) => "Кушымта кагыйдәләрен Кушымталар битендә үзгәртегез",

            (IdId, Self::Empty) => "Nama tidak boleh kosong",
            (IdId, Self::ReservedDoubleUnderscore) => "Nama tidak boleh diawali \"__\" (direservasi)",
            (IdId, Self::ContainsSlash) => "Nama tidak boleh berisi \"/\"",
            (IdId, Self::ReservedManualPrefix) => "\"手动\" dicadangkan untuk node manual",
            (IdId, Self::ReservedMihomoBuiltin) => "Bentrok dengan nama bawaan mihomo",
            (IdId, Self::InvalidGroupId) => "ID grup tidak valid",
            (IdId, Self::DuplicateGroupId) => "ID grup duplikat",
            (IdId, Self::DirectFaultPolicyMustBeDirect) => "Kebijakan kegagalan untuk target langsung harus Langsung",
            (IdId, Self::AppRuleEditInAppsPage) => "Edit aturan aplikasi di halaman Aplikasi",

            (Ar, Self::Empty) => "لا يمكن أن يكون الاسم فارغًا",
            (Ar, Self::ReservedDoubleUnderscore) => "لا يمكن أن يبدأ الاسم بـ \"__\" (محجوز)",
            (Ar, Self::ContainsSlash) => "لا يمكن أن يحتوي الاسم على \"/\"",
            (Ar, Self::ReservedManualPrefix) => "\"手动\" محجوز للعقد اليدوية",
            (Ar, Self::ReservedMihomoBuiltin) => "يتعارض مع اسم مدمج في mihomo",
            (Ar, Self::InvalidGroupId) => "معرّف المجموعة غير صالح",
            (Ar, Self::DuplicateGroupId) => "معرّف المجموعة مكرر",
            (Ar, Self::DirectFaultPolicyMustBeDirect) => "يجب أن تكون سياسة الفشل للوجهة المباشرة هي مباشر",
            (Ar, Self::AppRuleEditInAppsPage) => "يرجى تعديل قواعد التطبيقات من صفحة التطبيقات",

            (KoKr, Self::Empty) => "이름은 비워 둘 수 없습니다",
            (KoKr, Self::ReservedDoubleUnderscore) => "이름은 \"__\"로 시작할 수 없습니다 (예약됨)",
            (KoKr, Self::ContainsSlash) => "이름에 \"/\"를 포함할 수 없습니다",
            (KoKr, Self::ReservedManualPrefix) => "\"手动\"은 수동 노드용으로 예약되어 있습니다",
            (KoKr, Self::ReservedMihomoBuiltin) => "내장 mihomo 이름과 충돌합니다",
            (KoKr, Self::InvalidGroupId) => "그룹 ID가 올바르지 않습니다",
            (KoKr, Self::DuplicateGroupId) => "중복된 그룹 ID입니다",
            (KoKr, Self::DirectFaultPolicyMustBeDirect) => "직접 연결 대상의 장애 정책은 직접 연결이어야 합니다",
            (KoKr, Self::AppRuleEditInAppsPage) => "앱 규칙은 앱 페이지에서 편집하세요",

            (TrTr, Self::Empty) => "Ad boş olamaz",
            (TrTr, Self::ReservedDoubleUnderscore) => "Ad \"__\" ile başlayamaz (ayrılmıştır)",
            (TrTr, Self::ContainsSlash) => "Ad \"/\" içeremez",
            (TrTr, Self::ReservedManualPrefix) => "\"手动\" manuel düğümler için ayrılmıştır",
            (TrTr, Self::ReservedMihomoBuiltin) => "Yerleşik bir mihomo adıyla çakışıyor",
            (TrTr, Self::InvalidGroupId) => "Geçersiz grup kimliği",
            (TrTr, Self::DuplicateGroupId) => "Yinelenen grup kimliği",
            (TrTr, Self::DirectFaultPolicyMustBeDirect) => "Doğrudan hedef için hata politikası Doğrudan olmalıdır",
            (TrTr, Self::AppRuleEditInAppsPage) => "Lütfen uygulama kurallarını Uygulamalar sayfasında düzenleyin",

            (DeDe, Self::Empty) => "Name darf nicht leer sein",
            (DeDe, Self::ReservedDoubleUnderscore) => "Name darf nicht mit \"__\" beginnen (reserviert)",
            (DeDe, Self::ContainsSlash) => "Name darf kein \"/\" enthalten",
            (DeDe, Self::ReservedManualPrefix) => "\"手动\" ist für manuelle Knoten reserviert",
            (DeDe, Self::ReservedMihomoBuiltin) => "Kollidiert mit einem integrierten mihomo-Namen",
            (DeDe, Self::InvalidGroupId) => "Ungültige Gruppen-ID",
            (DeDe, Self::DuplicateGroupId) => "Doppelte Gruppen-ID",
            (DeDe, Self::DirectFaultPolicyMustBeDirect) => "Fehlerstrategie für ein direktes Ziel muss Direkt sein",
            (DeDe, Self::AppRuleEditInAppsPage) => "Bitte bearbeiten Sie App-Regeln auf der Seite Apps",

            (EsEs, Self::Empty) => "El nombre no puede estar vacío",
            (EsEs, Self::ReservedDoubleUnderscore) => "El nombre no puede empezar por \"__\" (reservado)",
            (EsEs, Self::ContainsSlash) => "El nombre no puede contener \"/\"",
            (EsEs, Self::ReservedManualPrefix) => "\"手动\" está reservado para nodos manuales",
            (EsEs, Self::ReservedMihomoBuiltin) => "Entra en conflicto con un nombre integrado de mihomo",
            (EsEs, Self::InvalidGroupId) => "ID de grupo no válido",
            (EsEs, Self::DuplicateGroupId) => "ID de grupo duplicado",
            (EsEs, Self::DirectFaultPolicyMustBeDirect) => "La política ante fallos para un destino directo debe ser Directo",
            (EsEs, Self::AppRuleEditInAppsPage) => "Edite las reglas de aplicación en la página Aplicaciones",

            (JaJp, Self::Empty) => "名前を入力してください",
            (JaJp, Self::ReservedDoubleUnderscore) => "名前を \"__\" で始めることはできません（予約済み）",
            (JaJp, Self::ContainsSlash) => "名前に \"/\" を含めることはできません",
            (JaJp, Self::ReservedManualPrefix) => "\"手动\" は手動ノード用に予約されています",
            (JaJp, Self::ReservedMihomoBuiltin) => "mihomo の組み込み名と競合しています",
            (JaJp, Self::InvalidGroupId) => "グループ ID が無効です",
            (JaJp, Self::DuplicateGroupId) => "グループ ID が重複しています",
            (JaJp, Self::DirectFaultPolicyMustBeDirect) => "ダイレクト宛先の障害時ポリシーはダイレクトである必要があります",
            (JaJp, Self::AppRuleEditInAppsPage) => "アプリルールは「アプリ」ページで編集してください",

            (PtBr, Self::Empty) => "O nome não pode estar vazio",
            (PtBr, Self::ReservedDoubleUnderscore) => "O nome não pode começar com \"__\" (reservado)",
            (PtBr, Self::ContainsSlash) => "O nome não pode conter \"/\"",
            (PtBr, Self::ReservedManualPrefix) => "\"手动\" é reservado para nós manuais",
            (PtBr, Self::ReservedMihomoBuiltin) => "Conflita com um nome integrado do mihomo",
            (PtBr, Self::InvalidGroupId) => "ID de grupo inválido",
            (PtBr, Self::DuplicateGroupId) => "ID de grupo duplicado",
            (PtBr, Self::DirectFaultPolicyMustBeDirect) => "A política de falha para um destino direto deve ser Direto",
            (PtBr, Self::AppRuleEditInAppsPage) => "Edite as regras do aplicativo na página Aplicativos",
        }
    }

    pub fn message_zh(self) -> &'static str {
        self.message_in(routa_procsvc_proto::ResolvedLanguage::ZhCn)
    }
}

#[derive(serde::Serialize, Clone, Debug, PartialEq, Eq, specta::Type)]
pub enum ProxyProblem {
    InvalidNodeId,
    DuplicateNodeId,
    MustBeObject,
    MissingType,
    TailscaleUseTailscalePage,
    MissingName,
    HostnameEmpty,
    InvalidDomainOrCidr { value: String },
}

impl ProxyProblem {
    pub fn message_in(&self, lang: routa_procsvc_proto::ResolvedLanguage) -> String {
        use routa_procsvc_proto::ResolvedLanguage::*;
        match (lang, self) {
            (ZhCn, Self::InvalidNodeId) => "节点 id 无效".into(),
            (ZhCn, Self::DuplicateNodeId) => "节点 id 重复".into(),
            (ZhCn, Self::MustBeObject) => "代理配置必须是对象".into(),
            (ZhCn, Self::MissingType) => "缺少 type".into(),
            (ZhCn, Self::TailscaleUseTailscalePage) => "Tailscale 节点请在 Tailscale 页创建".into(),
            (ZhCn, Self::MissingName) => "缺少 name".into(),
            (ZhCn, Self::HostnameEmpty) => "hostname 不能为空".into(),
            (ZhCn, Self::InvalidDomainOrCidr { value }) => format!("无效的域名 / IPv4 CIDR 规则：{value}"),

            (ZhTw, Self::InvalidNodeId) => "節點 ID 無效".into(),
            (ZhTw, Self::DuplicateNodeId) => "節點 ID 重複".into(),
            (ZhTw, Self::MustBeObject) => "代理設定必須是物件".into(),
            (ZhTw, Self::MissingType) => "缺少 type".into(),
            (ZhTw, Self::TailscaleUseTailscalePage) => "Tailscale 節點請在 Tailscale 頁建立".into(),
            (ZhTw, Self::MissingName) => "缺少 name".into(),
            (ZhTw, Self::HostnameEmpty) => "hostname 不能為空".into(),
            (ZhTw, Self::InvalidDomainOrCidr { value }) => format!("無效的網域 / IPv4 CIDR 規則：{value}"),

            (EnUs, Self::InvalidNodeId) => "Invalid node ID".into(),
            (EnUs, Self::DuplicateNodeId) => "Duplicate node ID".into(),
            (EnUs, Self::MustBeObject) => "Proxy config must be an object".into(),
            (EnUs, Self::MissingType) => "Missing type".into(),
            (EnUs, Self::TailscaleUseTailscalePage) => "Create Tailscale nodes on the Tailscale page".into(),
            (EnUs, Self::MissingName) => "Missing name".into(),
            (EnUs, Self::HostnameEmpty) => "Hostname cannot be empty".into(),
            (EnUs, Self::InvalidDomainOrCidr { value }) => format!("Invalid domain / IPv4 CIDR rule: {value}"),

            (RuRu, Self::InvalidNodeId) => "Недопустимый ID узла".into(),
            (RuRu, Self::DuplicateNodeId) => "Повторяющийся ID узла".into(),
            (RuRu, Self::MustBeObject) => "Конфигурация прокси должна быть объектом".into(),
            (RuRu, Self::MissingType) => "Отсутствует поле type".into(),
            (RuRu, Self::TailscaleUseTailscalePage) => "Создавайте узлы Tailscale на странице Tailscale".into(),
            (RuRu, Self::MissingName) => "Отсутствует поле name".into(),
            (RuRu, Self::HostnameEmpty) => "Поле hostname не может быть пустым".into(),
            (RuRu, Self::InvalidDomainOrCidr { value }) => format!("Недопустимое правило домена / IPv4 CIDR: {value}"),

            (FaIr, Self::InvalidNodeId) => "شناسه گره نامعتبر است".into(),
            (FaIr, Self::DuplicateNodeId) => "شناسه گره تکراری است".into(),
            (FaIr, Self::MustBeObject) => "پیکربندی پروکسی باید یک شیء باشد".into(),
            (FaIr, Self::MissingType) => "فیلد type موجود نیست".into(),
            (FaIr, Self::TailscaleUseTailscalePage) => "گره‌های Tailscale را در صفحه Tailscale ایجاد کنید".into(),
            (FaIr, Self::MissingName) => "فیلد name موجود نیست".into(),
            (FaIr, Self::HostnameEmpty) => "فیلد hostname نمی‌تواند خالی باشد".into(),
            (FaIr, Self::InvalidDomainOrCidr { value }) => format!("قانون دامنه / IPv4 CIDR نامعتبر: {value}"),

            (TtRu, Self::InvalidNodeId) => "Төен ID-сы дөрес түгел".into(),
            (TtRu, Self::DuplicateNodeId) => "Кабатланган төен ID-сы".into(),
            (TtRu, Self::MustBeObject) => "Прокси көйләве объект булырга тиеш".into(),
            (TtRu, Self::MissingType) => "type кыры җитми".into(),
            (TtRu, Self::TailscaleUseTailscalePage) => "Tailscale төеннәрен Tailscale битендә ясагыз".into(),
            (TtRu, Self::MissingName) => "name кыры җитми".into(),
            (TtRu, Self::HostnameEmpty) => "hostname буш була алмый".into(),
            (TtRu, Self::InvalidDomainOrCidr { value }) => format!("Домен / IPv4 CIDR кагыйдәсе дөрес түгел: {value}"),

            (IdId, Self::InvalidNodeId) => "ID node tidak valid".into(),
            (IdId, Self::DuplicateNodeId) => "ID node duplikat".into(),
            (IdId, Self::MustBeObject) => "Konfigurasi proksi harus berupa objek".into(),
            (IdId, Self::MissingType) => "Bidang type tidak ada".into(),
            (IdId, Self::TailscaleUseTailscalePage) => "Buat node Tailscale di halaman Tailscale".into(),
            (IdId, Self::MissingName) => "Bidang name tidak ada".into(),
            (IdId, Self::HostnameEmpty) => "Hostname tidak boleh kosong".into(),
            (IdId, Self::InvalidDomainOrCidr { value }) => format!("Aturan domain / IPv4 CIDR tidak valid: {value}"),

            (Ar, Self::InvalidNodeId) => "معرّف العقدة غير صالح".into(),
            (Ar, Self::DuplicateNodeId) => "معرّف العقدة مكرر".into(),
            (Ar, Self::MustBeObject) => "يجب أن يكون تكوين الوكيل كائنًا".into(),
            (Ar, Self::MissingType) => "الحقل type مفقود".into(),
            (Ar, Self::TailscaleUseTailscalePage) => "أنشئ عقد Tailscale من صفحة Tailscale".into(),
            (Ar, Self::MissingName) => "الحقل name مفقود".into(),
            (Ar, Self::HostnameEmpty) => "لا يمكن أن يكون hostname فارغًا".into(),
            (Ar, Self::InvalidDomainOrCidr { value }) => format!("قاعدة نطاق / IPv4 CIDR غير صالحة: {value}"),

            (KoKr, Self::InvalidNodeId) => "노드 ID가 올바르지 않습니다".into(),
            (KoKr, Self::DuplicateNodeId) => "중복된 노드 ID입니다".into(),
            (KoKr, Self::MustBeObject) => "프록시 구성은 객체여야 합니다".into(),
            (KoKr, Self::MissingType) => "type 항목이 없습니다".into(),
            (KoKr, Self::TailscaleUseTailscalePage) => "Tailscale 노드는 Tailscale 페이지에서 만드세요".into(),
            (KoKr, Self::MissingName) => "name 항목이 없습니다".into(),
            (KoKr, Self::HostnameEmpty) => "hostname은 비워 둘 수 없습니다".into(),
            (KoKr, Self::InvalidDomainOrCidr { value }) => format!("유효하지 않은 도메인 / IPv4 CIDR 규칙: {value}"),

            (TrTr, Self::InvalidNodeId) => "Geçersiz düğüm kimliği".into(),
            (TrTr, Self::DuplicateNodeId) => "Yinelenen düğüm kimliği".into(),
            (TrTr, Self::MustBeObject) => "Proxy yapılandırması bir nesne olmalıdır".into(),
            (TrTr, Self::MissingType) => "type alanı eksik".into(),
            (TrTr, Self::TailscaleUseTailscalePage) => "Tailscale düğümlerini Tailscale sayfasında oluşturun".into(),
            (TrTr, Self::MissingName) => "name alanı eksik".into(),
            (TrTr, Self::HostnameEmpty) => "Hostname boş olamaz".into(),
            (TrTr, Self::InvalidDomainOrCidr { value }) => format!("Geçersiz alan adı / IPv4 CIDR kuralı: {value}"),

            (DeDe, Self::InvalidNodeId) => "Ungültige Knoten-ID".into(),
            (DeDe, Self::DuplicateNodeId) => "Doppelte Knoten-ID".into(),
            (DeDe, Self::MustBeObject) => "Proxy-Konfiguration muss ein Objekt sein".into(),
            (DeDe, Self::MissingType) => "Feld type fehlt".into(),
            (DeDe, Self::TailscaleUseTailscalePage) => "Erstellen Sie Tailscale-Knoten auf der Tailscale-Seite".into(),
            (DeDe, Self::MissingName) => "Feld name fehlt".into(),
            (DeDe, Self::HostnameEmpty) => "Hostname darf nicht leer sein".into(),
            (DeDe, Self::InvalidDomainOrCidr { value }) => format!("Ungültige Domain- / IPv4-CIDR-Regel: {value}"),

            (EsEs, Self::InvalidNodeId) => "ID de nodo no válido".into(),
            (EsEs, Self::DuplicateNodeId) => "ID de nodo duplicado".into(),
            (EsEs, Self::MustBeObject) => "La configuración del proxy debe ser un objeto".into(),
            (EsEs, Self::MissingType) => "Falta el campo type".into(),
            (EsEs, Self::TailscaleUseTailscalePage) => "Cree nodos Tailscale en la página Tailscale".into(),
            (EsEs, Self::MissingName) => "Falta el campo name".into(),
            (EsEs, Self::HostnameEmpty) => "El nombre de host no puede estar vacío".into(),
            (EsEs, Self::InvalidDomainOrCidr { value }) => format!("Regla de dominio / IPv4 CIDR no válida: {value}"),

            (JaJp, Self::InvalidNodeId) => "ノード ID が無効です".into(),
            (JaJp, Self::DuplicateNodeId) => "ノード ID が重複しています".into(),
            (JaJp, Self::MustBeObject) => "プロキシ設定はオブジェクトである必要があります".into(),
            (JaJp, Self::MissingType) => "type がありません".into(),
            (JaJp, Self::TailscaleUseTailscalePage) => "Tailscale ノードは Tailscale ページで作成してください".into(),
            (JaJp, Self::MissingName) => "name がありません".into(),
            (JaJp, Self::HostnameEmpty) => "hostname を入力してください".into(),
            (JaJp, Self::InvalidDomainOrCidr { value }) => format!("無効なドメイン / IPv4 CIDR ルール: {value}"),

            (PtBr, Self::InvalidNodeId) => "ID de nó inválido".into(),
            (PtBr, Self::DuplicateNodeId) => "ID de nó duplicado".into(),
            (PtBr, Self::MustBeObject) => "A configuração do proxy deve ser um objeto".into(),
            (PtBr, Self::MissingType) => "Campo type ausente".into(),
            (PtBr, Self::TailscaleUseTailscalePage) => "Crie nós Tailscale na página Tailscale".into(),
            (PtBr, Self::MissingName) => "Campo name ausente".into(),
            (PtBr, Self::HostnameEmpty) => "O hostname não pode estar vazio".into(),
            (PtBr, Self::InvalidDomainOrCidr { value }) => format!("Regra de domínio / IPv4 CIDR inválida: {value}"),
        }
    }

    pub fn message_zh(&self) -> String {
        self.message_in(routa_procsvc_proto::ResolvedLanguage::ZhCn)
    }
}

#[derive(serde::Serialize, Clone, Debug, PartialEq, Eq, specta::Type)]
pub enum IntervalField {
    DelayTestIntervalMins,
    SubscriptionUpdateIntervalMins { subscription: String },
    NodeMonitorIntervalSecs,
    NodeMonitorFailThreshold,
    NodeMonitorLatencyLimitMs,
}

#[derive(serde::Serialize, Clone, Debug, PartialEq, Eq, specta::Type)]
pub enum DanglingTarget {
    ManualNodeGroup { node: String, group_id: String },
    ListenerExit { listener: String, exit_id: String },
    SubscriptionFallbackListener { subscription: String },
    SubscriptionFallbackExit { subscription: String, exit_id: String },
    ExitNotFound,
    NotGroupMember,
    ExitNotGroup,
    ReplacementIsDeletedNode,
    ShuttingDown,
    SubscriptionPreviewStale,
    SubscriptionUrlDuplicate,
    ReplacementRequired,
    ReplacementUnavailable,
    ReplacementFromOtherSource,
    SubscriptionRestoreExpired,
}

#[derive(serde::Serialize, Clone, Debug, PartialEq, specta::Type)]
pub enum ValidationError {
    DuplicateName { kind: DuplicateKind, name: String },
    PortConflict { port: u16, with: PortConflictTarget },
    InvalidName { name: String, reason: NameProblem },
    IntervalOutOfRange { field: IntervalField, value: u32 },
    DanglingRef { target: DanglingTarget },
    /// A Tailscale instance used by the exit is bound to a different interface than the exit.
    InterfaceMismatch { exit: String, node: String },
    RuleInterfaceMismatch { rule: String, node: String },
    InvalidProxy { name: String, reason: ProxyProblem },
    /// The generated config was rejected by `mihomo -t`.
    CoreRejected { message: String },
    TunUnavailable { message: String },
    /// 同一个进程名或同一条路径出现在多处：同类条目只能属于一条规则。
    DuplicateProcessRule { exe_path: String },
    InvalidExePath { exe_path: String, reason: ExePathProblem },
    EmptyProcessRule { rule: String },
    /// 手动规则里的进程已由应用页管理；`app` 是应用规则的名称（应用显示名）。
    AppProcess { exe_path: String, app: String },
}

impl ValidationError {
    pub fn message_in(&self, lang: routa_procsvc_proto::ResolvedLanguage) -> String {
        use routa_procsvc_proto::Localized;
        use routa_procsvc_proto::ResolvedLanguage::*;
        match (lang, self) {
            (ZhCn, Self::DuplicateName { name, .. }) => format!("名称「{name}」已存在"),
            (ZhTw, Self::DuplicateName { name, .. }) => format!("名稱「{name}」已存在"),
            (EnUs, Self::DuplicateName { name, .. }) => format!("Name \"{name}\" already exists"),
            (RuRu, Self::DuplicateName { name, .. }) => format!("Имя «{name}» уже существует"),
            (FaIr, Self::DuplicateName { name, .. }) => format!("نام «{name}» از قبل وجود دارد"),
            (TtRu, Self::DuplicateName { name, .. }) => format!("«{name}» исеме инде бар"),
            (IdId, Self::DuplicateName { name, .. }) => format!("Nama \"{name}\" sudah ada"),
            (Ar, Self::DuplicateName { name, .. }) => format!("الاسم \"{name}\" موجود بالفعل"),
            (KoKr, Self::DuplicateName { name, .. }) => format!("이름 \"{name}\"이(가) 이미 존재합니다"),
            (TrTr, Self::DuplicateName { name, .. }) => format!("\"{name}\" adı zaten mevcut"),
            (DeDe, Self::DuplicateName { name, .. }) => format!("Name \"{name}\" existiert bereits"),
            (EsEs, Self::DuplicateName { name, .. }) => format!("El nombre \"{name}\" ya existe"),
            (JaJp, Self::DuplicateName { name, .. }) => format!("名前「{name}」は既に存在します"),
            (PtBr, Self::DuplicateName { name, .. }) => format!("O nome \"{name}\" já existe"),

            (lang, Self::PortConflict { port, with }) => {
                let target = match with {
                    PortConflictTarget::Controller => crate::i18n::t_in(lang, Localized {
                        zh_cn: "控制端口",
                        zh_tw: "控制連接埠",
                        en_us: "Controller port",
                        ru_ru: "Порт контроллера",
                        fa_ir: "پورت کنترلر",
                        tt_ru: "Контроллер порты",
                        id_id: "Port pengontrol",
                        ar: "منفذ وحدة التحكم",
                        ko_kr: "컨트롤러 포트",
                        tr_tr: "Denetleyici bağlantı noktası",
                        de_de: "Controller-Port",
                        es_es: "Puerto del controlador",
                        ja_jp: "コントローラーポート",
                        pt_br: "Porta do controlador",
                    }),
                    PortConflictTarget::Listener(name) => name.as_str(),
                };
                match lang {
                    ZhCn => format!("端口 {port} 已被「{target}」占用"),
                    ZhTw => format!("連接埠 {port} 已被「{target}」佔用"),
                    EnUs => format!("Port {port} is already used by \"{target}\""),
                    RuRu => format!("Порт {port} уже используется: «{target}»"),
                    FaIr => format!("پورت {port} توسط «{target}» در حال استفاده است"),
                    TtRu => format!("{port} порты «{target}» тарафыннан кулланыла"),
                    IdId => format!("Port {port} sudah digunakan oleh \"{target}\""),
                    Ar => format!("المنفذ {port} مستخدم بالفعل من قبل \"{target}\""),
                    KoKr => format!("포트 {port}이(가) \"{target}\"에서 이미 사용 중입니다"),
                    TrTr => format!("{port} bağlantı noktası \"{target}\" tarafından zaten kullanılıyor"),
                    DeDe => format!("Port {port} wird bereits von \"{target}\" verwendet"),
                    EsEs => format!("El puerto {port} ya está siendo usado por \"{target}\""),
                    JaJp => format!("ポート {port} は「{target}」によって使用中です"),
                    PtBr => format!("A porta {port} já está em uso por \"{target}\""),
                }
            }
            (lang, Self::InvalidName { reason, .. }) => reason.message_in(lang).to_string(),
            (lang, Self::InvalidProxy { reason, .. }) => reason.message_in(lang),
            (lang, Self::InvalidExePath { reason, .. }) => reason.message_in(lang),

            (lang, Self::IntervalOutOfRange { .. }) => crate::i18n::t_in(lang, Localized {
                zh_cn: "更新间隔不在允许范围内",
                zh_tw: "更新間隔不在允許範圍內",
                en_us: "Interval is out of allowed range",
                ru_ru: "Интервал вне допустимого диапазона",
                fa_ir: "بازه زمانی خارج از محدوده مجاز است",
                tt_ru: "Яңарту интервалы рөхсәт ителгән чиктән тыш",
                id_id: "Interval di luar rentang yang diizinkan",
                ar: "الفاصل الزمني خارج النطاق المسموح به",
                ko_kr: "간격이 허용 범위를 벗어났습니다",
                tr_tr: "Aralık izin verilen sınırların dışında",
                de_de: "Intervall liegt außerhalb des zulässigen Bereichs",
                es_es: "El intervalo está fuera del rango permitido",
                ja_jp: "間隔が許容範囲外です",
                pt_br: "O intervalo está fora do limite permitido",
            }).into(),

            (lang, Self::DanglingRef { .. }) => crate::i18n::t_in(lang, Localized {
                zh_cn: "引用的监听器、出口或节点已不存在，请重新选择",
                zh_tw: "參照的監聽器、出口或節點已不存在，請重新選擇",
                en_us: "Referenced proxy, exit, or node no longer exists; please re-select",
                ru_ru: "Указанный прокси, выход или узел больше не существует; выберите другой",
                fa_ir: "پروکسی، خروجی یا گره ارجاع‌شده دیگر وجود ندارد؛ لطفاً دوباره انتخاب کنید",
                tt_ru: "Күрсәтелгән прокси, чыгу яки төен бүтән юк; яңадан сайлагыз",
                id_id: "Proksi, exit, atau node yang direferensikan tidak ada lagi; pilih ulang",
                ar: "الوكيل أو المخرج أو العقدة المشار إليها لم تعد موجودة؛ يرجى إعادة الاختيار",
                ko_kr: "참조된 프록시, 출구 또는 노드가 더 이상 존재하지 않습니다. 다시 선택하세요",
                tr_tr: "Başvurulan proxy, çıkış veya düğüm artık yok; lütfen yeniden seçin",
                de_de: "Referenzierter Proxy, Exit oder Knoten existiert nicht mehr; bitte neu wählen",
                es_es: "El proxy, salida o nodo referenciado ya no existe; vuelva a seleccionarlo",
                ja_jp: "参照先のプロキシ、出口、またはノードが存在しません。選択し直してください",
                pt_br: "O proxy, saída ou nó referenciado não existe mais; selecione novamente",
            }).into(),

            (ZhCn, Self::InterfaceMismatch { exit, node }) => format!("出口「{exit}」与 Tailscale 节点「{node}」绑定的网卡不一致"),
            (ZhTw, Self::InterfaceMismatch { exit, node }) => format!("出口「{exit}」與 Tailscale 節點「{node}」繫結的網卡不一致"),
            (EnUs, Self::InterfaceMismatch { exit, node }) => format!("Exit \"{exit}\" and Tailscale node \"{node}\" use different network interfaces"),
            (RuRu, Self::InterfaceMismatch { exit, node }) => format!("Выход «{exit}» и узел Tailscale «{node}» используют разные сетевые интерфейсы"),
            (FaIr, Self::InterfaceMismatch { exit, node }) => format!("خروجی «{exit}» و گره Tailscale «{node}» از رابط‌های شبکه متفاوتی استفاده می‌کنند"),
            (TtRu, Self::InterfaceMismatch { exit, node }) => format!("«{exit}» чыгуы һәм «{node}» Tailscale төене төрле челтәр интерфейсларын куллана"),
            (IdId, Self::InterfaceMismatch { exit, node }) => format!("Exit \"{exit}\" dan node Tailscale \"{node}\" menggunakan antarmuka jaringan berbeda"),
            (Ar, Self::InterfaceMismatch { exit, node }) => format!("المخرج \"{exit}\" وعقدة Tailscale \"{node}\" يستخدمان واجهتي شبكة مختلفتين"),
            (KoKr, Self::InterfaceMismatch { exit, node }) => format!("출구 \"{exit}\"와(과) Tailscale 노드 \"{node}\"가 서로 다른 네트워크 인터페이스를 사용합니다"),
            (TrTr, Self::InterfaceMismatch { exit, node }) => format!("\"{exit}\" çıkışı ve \"{node}\" Tailscale düğümü farklı ağ arayüzleri kullanıyor"),
            (DeDe, Self::InterfaceMismatch { exit, node }) => format!("Exit \"{exit}\" und Tailscale-Knoten \"{node}\" verwenden unterschiedliche Netzwerkschnittstellen"),
            (EsEs, Self::InterfaceMismatch { exit, node }) => format!("La salida \"{exit}\" y el nodo Tailscale \"{node}\" usan interfaces de red diferentes"),
            (JaJp, Self::InterfaceMismatch { exit, node }) => format!("出口「{exit}」と Tailscale ノード「{node}」が異なるネットワークインターフェースを使用しています"),
            (PtBr, Self::InterfaceMismatch { exit, node }) => format!("A saída \"{exit}\" e o nó Tailscale \"{node}\" usam interfaces de rede diferentes"),

            (ZhCn, Self::RuleInterfaceMismatch { rule, node }) => format!("规则「{rule}」与 Tailscale 节点「{node}」绑定的网卡不一致"),
            (ZhTw, Self::RuleInterfaceMismatch { rule, node }) => format!("規則「{rule}」與 Tailscale 節點「{node}」繫結的網卡不一致"),
            (EnUs, Self::RuleInterfaceMismatch { rule, node }) => format!("Rule \"{rule}\" and Tailscale node \"{node}\" use different network interfaces"),
            (RuRu, Self::RuleInterfaceMismatch { rule, node }) => format!("Правило «{rule}» и узел Tailscale «{node}» используют разные сетевые интерфейсы"),
            (FaIr, Self::RuleInterfaceMismatch { rule, node }) => format!("قانون «{rule}» و گره Tailscale «{node}» از رابط‌های شبکه متفاوتی استفاده می‌کنند"),
            (TtRu, Self::RuleInterfaceMismatch { rule, node }) => format!("«{rule}» кагыйдәсе һәм «{node}» Tailscale төене төрле челтәр интерфейсларын куллана"),
            (IdId, Self::RuleInterfaceMismatch { rule, node }) => format!("Aturan \"{rule}\" dan node Tailscale \"{node}\" menggunakan antarmuka jaringan berbeda"),
            (Ar, Self::RuleInterfaceMismatch { rule, node }) => format!("القاعدة \"{rule}\" وعقدة Tailscale \"{node}\" تستخدمان واجهتي شبكة مختلفتين"),
            (KoKr, Self::RuleInterfaceMismatch { rule, node }) => format!("규칙 \"{rule}\"와(과) Tailscale 노드 \"{node}\"가 서로 다른 네트워크 인터페이스를 사용합니다"),
            (TrTr, Self::RuleInterfaceMismatch { rule, node }) => format!("\"{rule}\" kuralı ve \"{node}\" Tailscale düğümü farklı ağ arayüzleri kullanıyor"),
            (DeDe, Self::RuleInterfaceMismatch { rule, node }) => format!("Regel \"{rule}\" und Tailscale-Knoten \"{node}\" verwenden unterschiedliche Netzwerkschnittstellen"),
            (EsEs, Self::RuleInterfaceMismatch { rule, node }) => format!("La regla \"{rule}\" y el nodo Tailscale \"{node}\" usan interfaces de red diferentes"),
            (JaJp, Self::RuleInterfaceMismatch { rule, node }) => format!("ルール「{rule}」と Tailscale ノード「{node}」が異なるネットワークインターフェースを使用しています"),
            (PtBr, Self::RuleInterfaceMismatch { rule, node }) => format!("A regra \"{rule}\" e o nó Tailscale \"{node}\" usam interfaces de rede diferentes"),

            (_, Self::TunUnavailable { message }) => message.clone(),

            (ZhCn, Self::CoreRejected { message }) => format!("内核未接受配置：{message}"),
            (ZhTw, Self::CoreRejected { message }) => format!("核心未接受設定：{message}"),
            (EnUs, Self::CoreRejected { message }) => format!("Core rejected config: {message}"),
            (RuRu, Self::CoreRejected { message }) => format!("Ядро отклонило конфигурацию: {message}"),
            (FaIr, Self::CoreRejected { message }) => format!("هسته پیکربندی را رد کرد: {message}"),
            (TtRu, Self::CoreRejected { message }) => format!("Үзәк көйләүне кире какты: {message}"),
            (IdId, Self::CoreRejected { message }) => format!("Inti menolak konfigurasi: {message}"),
            (Ar, Self::CoreRejected { message }) => format!("رفضت النواة التكوين: {message}"),
            (KoKr, Self::CoreRejected { message }) => format!("코어가 구성을 거부했습니다: {message}"),
            (TrTr, Self::CoreRejected { message }) => format!("Çekirdek yapılandırmayı reddetti: {message}"),
            (DeDe, Self::CoreRejected { message }) => format!("Kern hat die Konfiguration abgelehnt: {message}"),
            (EsEs, Self::CoreRejected { message }) => format!("El núcleo rechazó la configuración: {message}"),
            (JaJp, Self::CoreRejected { message }) => format!("コアが設定を拒否しました: {message}"),
            (PtBr, Self::CoreRejected { message }) => format!("O núcleo rejeitou a configuração: {message}"),

            (ZhCn, Self::DuplicateProcessRule { exe_path }) => format!("{exe_path} 已有分流规则"),
            (ZhTw, Self::DuplicateProcessRule { exe_path }) => format!("{exe_path} 已有分流規則"),
            (EnUs, Self::DuplicateProcessRule { exe_path }) => format!("{exe_path} already has a routing rule"),
            (RuRu, Self::DuplicateProcessRule { exe_path }) => format!("Для {exe_path} уже задано правило маршрутизации"),
            (FaIr, Self::DuplicateProcessRule { exe_path }) => format!("برای {exe_path} از قبل قانون مسیریابی وجود دارد"),
            (TtRu, Self::DuplicateProcessRule { exe_path }) => format!("{exe_path} өчен маршрутизация кагыйдәсе инде бар"),
            (IdId, Self::DuplicateProcessRule { exe_path }) => format!("{exe_path} sudah memiliki aturan perutean"),
            (Ar, Self::DuplicateProcessRule { exe_path }) => format!("{exe_path} لديه قاعدة توجيه بالفعل"),
            (KoKr, Self::DuplicateProcessRule { exe_path }) => format!("{exe_path}에 이미 라우팅 규칙이 있습니다"),
            (TrTr, Self::DuplicateProcessRule { exe_path }) => format!("{exe_path} için zaten bir yönlendirme kuralı var"),
            (DeDe, Self::DuplicateProcessRule { exe_path }) => format!("{exe_path} hat bereits eine Routing-Regel"),
            (EsEs, Self::DuplicateProcessRule { exe_path }) => format!("{exe_path} ya tiene una regla de enrutamiento"),
            (JaJp, Self::DuplicateProcessRule { exe_path }) => format!("{exe_path} には既にルーティングルールがあります"),
            (PtBr, Self::DuplicateProcessRule { exe_path }) => format!("{exe_path} já possui uma regra de roteamento"),

            (ZhCn, Self::EmptyProcessRule { rule }) => format!("规则「{rule}」至少要有一个进程"),
            (ZhTw, Self::EmptyProcessRule { rule }) => format!("規則「{rule}」至少要有一個處理程序"),
            (EnUs, Self::EmptyProcessRule { rule }) => format!("Rule \"{rule}\" must have at least one process"),
            (RuRu, Self::EmptyProcessRule { rule }) => format!("Правило «{rule}» должно содержать хотя бы один процесс"),
            (FaIr, Self::EmptyProcessRule { rule }) => format!("قانون «{rule}» باید حداقل یک فرآیند داشته باشد"),
            (TtRu, Self::EmptyProcessRule { rule }) => format!("«{rule}» кагыйдәсендә кимендә бер процесс булырга тиеш"),
            (IdId, Self::EmptyProcessRule { rule }) => format!("Aturan \"{rule}\" harus memiliki setidaknya satu proses"),
            (Ar, Self::EmptyProcessRule { rule }) => format!("يجب أن تحتوي القاعدة \"{rule}\" على عملية واحدة على الأقل"),
            (KoKr, Self::EmptyProcessRule { rule }) => format!("규칙 \"{rule}\"에는 최소 하나의 프로세스가 있어야 합니다"),
            (TrTr, Self::EmptyProcessRule { rule }) => format!("\"{rule}\" kuralında en az bir işlem bulunmalıdır"),
            (DeDe, Self::EmptyProcessRule { rule }) => format!("Regel \"{rule}\" muss mindestens einen Prozess enthalten"),
            (EsEs, Self::EmptyProcessRule { rule }) => format!("La regla \"{rule}\" debe tener al menos un proceso"),
            (JaJp, Self::EmptyProcessRule { rule }) => format!("ルール「{rule}」には少なくとも 1 つのプロセスが必要です"),
            (PtBr, Self::EmptyProcessRule { rule }) => format!("A regra \"{rule}\" deve ter pelo menos um processo"),

            (ZhCn, Self::AppProcess { exe_path, app }) => format!("{exe_path} 已由应用「{app}」管理，请在应用页操作"),
            (ZhTw, Self::AppProcess { exe_path, app }) => format!("{exe_path} 已由應用程式「{app}」管理，請在應用程式頁操作"),
            (EnUs, Self::AppProcess { exe_path, app }) => format!("{exe_path} is managed by app \"{app}\"; edit it on the Apps page"),
            (RuRu, Self::AppProcess { exe_path, app }) => format!("{exe_path} управляется приложением «{app}»; измените его на странице «Приложения»"),
            (FaIr, Self::AppProcess { exe_path, app }) => format!("{exe_path} توسط برنامه «{app}» مدیریت می‌شود؛ آن را در صفحه برنامه‌ها ویرایش کنید"),
            (TtRu, Self::AppProcess { exe_path, app }) => format!("{exe_path} «{app}» кушымтасы тарафыннан идарә ителә; Кушымталар битендә үзгәртегез"),
            (IdId, Self::AppProcess { exe_path, app }) => format!("{exe_path} dikelola oleh aplikasi \"{app}\"; edit di halaman Aplikasi"),
            (Ar, Self::AppProcess { exe_path, app }) => format!("{exe_path} يُدار بواسطة التطبيق \"{app}\"؛ عدّله من صفحة التطبيقات"),
            (KoKr, Self::AppProcess { exe_path, app }) => format!("{exe_path}은(는) \"{app}\" 앱에서 관리합니다. 앱 페이지에서 편집하세요"),
            (TrTr, Self::AppProcess { exe_path, app }) => format!("{exe_path}, \"{app}\" uygulaması tarafından yönetiliyor; Uygulamalar sayfasından düzenleyin"),
            (DeDe, Self::AppProcess { exe_path, app }) => format!("{exe_path} wird von der App \"{app}\" verwaltet; auf der Seite Apps bearbeiten"),
            (EsEs, Self::AppProcess { exe_path, app }) => format!("{exe_path} es administrado por la aplicación \"{app}\"; edítelo en la página Aplicaciones"),
            (JaJp, Self::AppProcess { exe_path, app }) => format!("{exe_path} はアプリ「{app}」で管理されています。「アプリ」ページで編集してください"),
            (PtBr, Self::AppProcess { exe_path, app }) => format!("{exe_path} é gerenciado pelo aplicativo \"{app}\"; edite na página Aplicativos"),
        }
    }

    pub fn message_zh(&self) -> String {
        self.message_in(routa_procsvc_proto::ResolvedLanguage::ZhCn)
    }
}

/// 规则的显示名：名称为空时用第一个进程的文件名。
pub fn process_rule_label(r: &ProcessRule) -> String {
    if !r.name.is_empty() {
        return r.name.clone();
    }
    r.processes.first().map(|p| process_file_name(&p.value).to_string()).unwrap_or_default()
}

/// 进程（进程名或完整路径）的文件名部分。
pub fn process_file_name(p: &str) -> &str {
    p.rsplit(['\\', '/']).next().unwrap_or(p)
}

pub(crate) fn process_entry_problem(kind: ProcessKind, value: &str) -> Option<ExePathProblem> {
    if value.chars().any(char::is_control) {
        return Some(ExePathProblem::ControlChars);
    }
    match kind {
        ProcessKind::Path => routa_procsvc_proto::exe_path_problem(value),
        ProcessKind::Name if !routa_procsvc_proto::is_process_name(value) =>
            Some(ExePathProblem::ProcessNameContainsPath),
        ProcessKind::Name => routa_procsvc_proto::process_name_problem(value),
    }
}

fn validate_process_routing(model: &Model, errors: &mut Vec<ValidationError>) {
    let pr = &model.process_routing;
    // 应用规则的进程名（小写）→ 应用规则名称。
    let app_names: std::collections::HashMap<String, &str> = pr
        .rules
        .iter()
        .filter(|r| r.app_id.is_some())
        .flat_map(|r| r.processes.iter().filter(|e| e.kind == ProcessKind::Name).map(move |e| (r, e)))
        .map(|(r, e)| (normalize_exe_path(&e.value).to_lowercase(), r.name.as_str()))
        .collect();
    // 每个合法条目按 (类型, 小写值) 分组，按出现顺序记下所在规则与规范化后的值。
    type Hits<'a> = Vec<(&'a ProcessRule, String)>;
    let mut groups: Vec<((ProcessKind, String), Hits)> = Vec::new();
    let mut index: std::collections::HashMap<(ProcessKind, String), usize> = std::collections::HashMap::new();
    for r in &pr.rules {
        if matches!(r.target, Some(RuleTarget::Direct)) && r.on_fault != FaultPolicy::Direct {
            errors.push(ValidationError::InvalidName {
                name: process_rule_label(r),
                reason: NameProblem::DirectFaultPolicyMustBeDirect,
            });
        }
        if r.processes.is_empty() {
            errors.push(ValidationError::EmptyProcessRule { rule: process_rule_label(r) });
        }
        for entry in &r.processes {
            let p = normalize_exe_path(&entry.value);
            if let Some(reason) = process_entry_problem(entry.kind, &p) {
                errors.push(ValidationError::InvalidExePath { exe_path: p, reason });
                continue;
            }
            // 进程名只与进程名比、路径只与路径比；按路径的规则优先，二者共存不算重复。
            let key = (entry.kind, p.to_lowercase());
            let i = *index.entry(key.clone()).or_insert_with(|| {
                groups.push((key, Vec::new()));
                groups.len() - 1
            });
            groups[i].1.push((r, p));
        }
    }
    for ((kind, low), hits) in &groups {
        let manual = hits.iter().find(|(r, _)| r.app_id.is_none());
        // 与应用规则重复，或手动规则的路径指向应用规则管理的进程名（服务优先按路径匹配，
        // 应用开关会因此失效）：提示该进程由哪个应用管理。
        let shared_app = hits.iter().map(|(r, _)| *r).find(|r| r.app_id.is_some() && hits.len() > 1);
        let path_app = || {
            manual
                .filter(|_| *kind == ProcessKind::Path)
                .and_then(|_| app_names.get(process_file_name(low)).copied())
        };
        match shared_app.map(|r| r.name.as_str()).or_else(path_app) {
            Some(app) => errors.push(ValidationError::AppProcess {
                exe_path: manual.unwrap_or_else(|| &hits[1]).1.clone(),
                app: app.to_string(),
            }),
            None if hits.len() > 1 => errors.push(ValidationError::DuplicateProcessRule { exe_path: hits[1].1.clone() }),
            None => {}
        }
    }

}

/// 规则的 exe 不得是 Routa 自身、内置 mihomo 或自定义内核（大小写不敏感）。
pub fn validate_forbidden_exes(pr: &ProcessRouting, forbidden: &[std::path::PathBuf]) -> Result<(), Vec<ValidationError>> {
    let keys: Vec<String> = forbidden
        .iter()
        .map(|p| normalize_exe_path(&p.to_string_lossy()).to_lowercase())
        .collect();
    // 按进程名的规则比较文件名，按完整路径的规则比较整条路径。
    let hits = |e: &ProcessEntry| {
        let p = normalize_exe_path(&e.value).to_lowercase();
        keys.iter().any(|k| if e.kind == ProcessKind::Path { *k == p } else { process_file_name(k) == p })
    };
    let errors: Vec<ValidationError> = pr
        .rules
        .iter()
        .flat_map(|r| r.processes.iter().filter(|p| hits(p)))
        .map(|p| ValidationError::InvalidExePath {
            exe_path: p.value.clone(),
            reason: ExePathProblem::ForbiddenSelfOrCore,
        })
        .collect();
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

/// An id safe to use as a single path component (e.g. `tailscale/<id>`): non-empty, `[A-Za-z0-9-]` only.
pub fn is_plain_id(id: &str) -> bool {
    !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

const MAX_INTERVAL_MINS: u32 = 525_600;

fn check_interval(field: IntervalField, v: Option<u32>, errors: &mut Vec<ValidationError>) {
    if let Some(value) = v {
        if !(1..=MAX_INTERVAL_MINS).contains(&value) {
            errors.push(ValidationError::IntervalOutOfRange { field, value });
        }
    }
}

/// 监测成员引用不存在的节点不算错误（订阅更新后节点可能消失），只校验数值范围。
fn check_node_monitor(m: &NodeMonitorSettings, errors: &mut Vec<ValidationError>) {
    let mut bad = |field: IntervalField, value: u32| {
        errors.push(ValidationError::IntervalOutOfRange { field, value })
    };
    if !MONITOR_INTERVALS.contains(&m.interval_secs) {
        bad(IntervalField::NodeMonitorIntervalSecs, m.interval_secs);
    }
    if !MONITOR_THRESHOLDS.contains(&m.fail_threshold) {
        bad(IntervalField::NodeMonitorFailThreshold, m.fail_threshold);
    }
    if let Some(v) = m.latency_limit_ms {
        if !(1..=60_000).contains(&v) {
            bad(IntervalField::NodeMonitorLatencyLimitMs, v);
        }
    }
}

fn check_name(name: &str, forbid_slash: bool, errors: &mut Vec<ValidationError>) {
    let mut invalid = |reason: NameProblem| {
        errors.push(ValidationError::InvalidName {
            name: name.to_string(),
            reason,
        })
    };
    if name.trim().is_empty() {
        invalid(NameProblem::Empty);
    }
    if name.starts_with("__") {
        invalid(NameProblem::ReservedDoubleUnderscore);
    }
    if forbid_slash && name.contains('/') {
        invalid(NameProblem::ContainsSlash);
    }
}

fn check_unique<'a>(
    kind: DuplicateKind,
    names: impl Iterator<Item = &'a str>,
    errors: &mut Vec<ValidationError>,
) {
    let mut seen = std::collections::HashSet::new();
    let mut reported = std::collections::HashSet::new();
    for n in names {
        if !seen.insert(n) && reported.insert(n) {
            errors.push(ValidationError::DuplicateName {
                kind,
                name: n.to_string(),
            });
        }
    }
}

fn validate_manual(model: &Model, errors: &mut Vec<ValidationError>) {
    check_unique(DuplicateKind::ManualNode, model.manual_nodes.iter().map(|n| n.name.as_str()), errors);
    check_unique(DuplicateKind::NodeGroup, model.node_groups.iter().map(|g| g.name.as_str()), errors);

    // Exit and subscription names share the proxy-name namespace with manual nodes ("手动/...").
    let reserved = model.subscriptions.iter().map(|s| &s.name).chain(model.exits.iter().map(|e| &e.name));
    for name in reserved {
        if name == super::resolve::MANUAL_PREFIX {
            errors.push(ValidationError::InvalidName {
                name: name.clone(),
                reason: NameProblem::ReservedManualPrefix,
            });
        }
    }
    let mut seen_group_ids = std::collections::HashSet::new();
    for g in &model.node_groups {
        if g.name.trim().is_empty() {
            errors.push(ValidationError::InvalidName {
                name: g.name.clone(),
                reason: NameProblem::Empty,
            });
        }
        let reason = if !is_plain_id(&g.id.0) {
            Some(NameProblem::InvalidGroupId)
        } else if !seen_group_ids.insert(&g.id.0) {
            Some(NameProblem::DuplicateGroupId)
        } else {
            None
        };
        if let Some(reason) = reason {
            errors.push(ValidationError::InvalidName { name: g.name.clone(), reason });
        }
    }

    let group_ids: std::collections::HashSet<&NodeGroupId> = model.node_groups.iter().map(|g| &g.id).collect();

    let mut seen_node_ids = std::collections::HashSet::new();
    for n in &model.manual_nodes {
        check_name(&n.name, false, errors);
        let mut bad: Vec<ProxyProblem> = Vec::new();
        // The id names the Tailscale state dir (`tailscale/<id>`).
        if !is_plain_id(&n.id.0) {
            bad.push(ProxyProblem::InvalidNodeId);
        } else if !seen_node_ids.insert(&n.id.0) {
            bad.push(ProxyProblem::DuplicateNodeId);
        }
        match &n.kind {
            ManualNodeKind::Proxy { raw } => match raw.as_object() {
                None => bad.push(ProxyProblem::MustBeObject),
                Some(o) => {
                    let non_empty = |k: &str| o.get(k).and_then(|v| v.as_str()).is_some_and(|v| !v.trim().is_empty());
                    if !non_empty("type") {
                        bad.push(ProxyProblem::MissingType);
                    } else if o["type"].as_str().is_some_and(|t| t.trim().eq_ignore_ascii_case("tailscale")) {
                        bad.push(ProxyProblem::TailscaleUseTailscalePage);
                    }
                    if !non_empty("name") {
                        bad.push(ProxyProblem::MissingName);
                    }
                }
            },
            ManualNodeKind::Tailscale(o) => {
                if o.hostname.trim().is_empty() {
                    bad.push(ProxyProblem::HostnameEmpty);
                }
            }
        }
        for reason in bad {
            errors.push(ValidationError::InvalidProxy { name: n.name.clone(), reason });
        }
        for g in &n.groups {
            if !group_ids.contains(g) {
                errors.push(ValidationError::DanglingRef {
                    target: DanglingTarget::ManualNodeGroup {
                        node: n.name.clone(),
                        group_id: g.0.clone(),
                    },
                });
            }
        }
    }

    // Missing manual nodes and custom groups in exits are health states
    // (`NodeMissing` / `AllMembersMissing`), matching subscription nodes.
    for e in &model.exits {
        for t in super::resolve::exit_tailscales(model, e) {
            if let ManualNodeKind::Tailscale(o) = &t.kind {
                if o.interface != e.interface {
                    errors.push(ValidationError::InterfaceMismatch { exit: e.name.clone(), node: t.name.clone() });
                }
            }
        }
    }
}

pub fn validate(model: &Model) -> Result<(), Vec<ValidationError>> {
    let mut errors = Vec::new();
    for l in &model.listeners {
        if let Some(routing) = &l.routing {
            for r in &routing.rules {
                let valid = match r.matcher {
                    RuleMatch::Domain | RuleMatch::DomainSuffix => !r.value.is_empty() && r.value.len() <= 253 && r.value.split('.').all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')),
                    RuleMatch::Ipv4Cidr => r.value.split_once('/').is_some_and(|(ip, bits)| ip.parse::<std::net::Ipv4Addr>().is_ok() && bits.parse::<u8>().is_ok_and(|n| n <= 32)),
                };
                if !valid {
                    errors.push(ValidationError::InvalidProxy {
                        name: l.name.clone(),
                        reason: ProxyProblem::InvalidDomainOrCidr { value: r.value.clone() },
                    });
                }
            }
        }
    }

    check_unique(DuplicateKind::Subscription, model.subscriptions.iter().map(|s| s.name.as_str()), &mut errors);
    check_unique(DuplicateKind::Exit, model.exits.iter().map(|e| e.name.as_str()), &mut errors);
    // 出口名与订阅名共用一个命名空间：节点名可含 "/"，
    // "{订阅}/{节点}" 可能等于 "{出口}/{订阅}/{节点}"。
    check_unique(
        DuplicateKind::ExitOrSubscription,
        model
            .exits
            .iter()
            .map(|e| e.name.as_str())
            .chain(model.subscriptions.iter().map(|s| s.name.as_str())),
        &mut errors,
    );
    check_unique(DuplicateKind::Listener, model.listeners.iter().map(|l| l.name.as_str()), &mut errors);

    for s in &model.subscriptions {
        check_name(&s.name, true, &mut errors);
    }
    for e in &model.exits {
        check_name(&e.name, true, &mut errors);
        const BUILTIN: [&str; 6] = ["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE", "GLOBAL"];
        if BUILTIN.iter().any(|b| b.eq_ignore_ascii_case(&e.name)) {
            errors.push(ValidationError::InvalidName {
                name: e.name.clone(),
                reason: NameProblem::ReservedMihomoBuiltin,
            });
        }
    }
    for l in &model.listeners {
        check_name(&l.name, false, &mut errors);
    }

    // 端口冲突（含用户停用的 listener：宁可拒绝也不留隐患）
    let controller = model.settings.controller_port;
    let mut port_owner: std::collections::HashMap<u16, &str> = std::collections::HashMap::new();
    for l in &model.listeners {
        if l.port == controller {
            errors.push(ValidationError::PortConflict {
                port: l.port,
                with: PortConflictTarget::Controller,
            });
        }
        match port_owner.get(&l.port) {
            Some(other) => errors.push(ValidationError::PortConflict {
                port: l.port,
                with: PortConflictTarget::Listener((*other).to_string()),
            }),
            None => {
                port_owner.insert(l.port, l.name.as_str());
            }
        }
    }

    check_interval(
        IntervalField::DelayTestIntervalMins,
        model.settings.delay_test_interval_mins,
        &mut errors,
    );
    for s in &model.subscriptions {
        check_interval(
            IntervalField::SubscriptionUpdateIntervalMins { subscription: s.name.clone() },
            s.update_interval_mins,
            &mut errors,
        );
    }
    check_node_monitor(&model.settings.node_monitor, &mut errors);

    // 引用的出口必须存在（节点缺失不是校验错误，而是健康状态）
    let exit_ids: std::collections::HashSet<&ExitId> = model.exits.iter().map(|e| &e.id).collect();
    for l in &model.listeners {
        if let Some(id) = &l.exit {
            if !exit_ids.contains(id) {
                errors.push(ValidationError::DanglingRef {
                    target: DanglingTarget::ListenerExit {
                        listener: l.name.clone(),
                        exit_id: id.0.clone(),
                    },
                });
            }
        }
    }
    for s in &model.subscriptions {
        if let Some(id) = &s.fallback_listener {
            if !model.listeners.iter().any(|l| &l.id == id) {
                errors.push(ValidationError::DanglingRef {
                    target: DanglingTarget::SubscriptionFallbackListener { subscription: s.name.clone() },
                });
            }
        }
        if let Some(id) = &s.fallback_exit {
            if !exit_ids.contains(id) {
                errors.push(ValidationError::DanglingRef {
                    target: DanglingTarget::SubscriptionFallbackExit {
                        subscription: s.name.clone(),
                        exit_id: id.0.clone(),
                    },
                });
            }
        }
    }

    validate_manual(model, &mut errors);
    validate_process_routing(model, &mut errors);

    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn exit(name: &str) -> Exit {
        Exit {
            id: ExitId::new(),
            name: name.into(),
            kind: ExitKind::Direct,
            interface: None,

        }
    }
    fn sub(name: &str) -> Subscription {
        Subscription {
            info: None,
            fallback_listener: None,
            id: SubscriptionId::new(),
            name: name.into(),
            url: "https://x".into(),
            update_interval_mins: Some(1440),
            fallback_exit: None,
            last_updated: None,
            last_result: None,
            nodes: vec![],
        }
    }
    fn errs(m: &Model) -> Vec<ValidationError> {
        validate(m).err().unwrap_or_default()
    }
    fn count_invalid(m: &Model, name: &str) -> usize {
        errs(m)
            .iter()
            .filter(|x| matches!(x, ValidationError::InvalidName { name: n, .. } if n == name))
            .count()
    }

    /// 按完整路径匹配的单进程规则。
    fn prule(path: &str, _l: &Listener) -> ProcessRule {
        ProcessRule { processes: vec![ProcessEntry::path(path)], ..ProcessRule::default() }
    }
    /// 按进程名匹配的规则。
    fn nrule(names: &[&str], _l: &Listener) -> ProcessRule {
        ProcessRule { processes: names.iter().map(|s| ProcessEntry::name(*s)).collect(), ..ProcessRule::default() }
    }

    fn dups(m: &Model) -> usize {
        errs(m).iter().filter(|x| matches!(x, ValidationError::DuplicateProcessRule { .. })).count()
    }

    #[test]
    fn name_rule_can_block() {
        let m = pmodel(|l| vec![ProcessRule { on_fault: FaultPolicy::Block, ..nrule(&["a.exe"], l) }]);
        assert_eq!(validate(&m), Ok(()));
        assert_eq!(validate(&pmodel(|l| vec![nrule(&["ChatGPT.exe", "codex.exe"], l)])), Ok(()));
        let e = errs(&pmodel(|l| vec![nrule(&[], l)]));
        assert!(matches!(&e[..], [ValidationError::EmptyProcessRule { .. }]), "{e:?}");
    }

    #[test]
    fn kind_must_match_value() {
        let e = errs(&pmodel(|l| vec![nrule(&[r"C:\a\b.exe"], l)]));
        assert!(matches!(&e[..], [ValidationError::InvalidExePath { reason: ExePathProblem::ProcessNameContainsPath, .. }]), "{e:?}");
        let e = errs(&pmodel(|l| vec![prule("b.exe", l)]));
        assert!(matches!(&e[..], [ValidationError::InvalidExePath { .. }]), "{e:?}");
    }

    #[test]
    fn name_and_path_of_same_program_coexist() {
        let m = pmodel(|l| vec![ProcessRule { processes: vec![ProcessEntry::name("a.exe"), ProcessEntry::path(r"C:\x\a.exe")], ..nrule(&[], l) }]);
        assert_eq!(validate(&m), Ok(()));
    }

    #[test]
    fn name_vs_other_rule_path_is_not_duplicate() {
        assert_eq!(validate(&pmodel(|l| vec![nrule(&["a.exe"], l), prule(r"C:\x\A.exe", l)])), Ok(()));
    }

    #[test]
    fn name_vs_name_and_same_path_are_duplicates() {
        for m in [
            pmodel(|l| vec![nrule(&["a.exe"], l), nrule(&["b.exe", "A.EXE"], l)]),
            pmodel(|l| vec![prule(r"C:\x\a.exe", l), prule("c:/X/A.exe", l)]),
            pmodel(|l| vec![nrule(&["a.exe", "A.EXE"], l)]),
        ] {
            assert_eq!(dups(&m), 1, "{:?}", errs(&m));
        }
    }

    #[test]
    fn disabled_rules_still_count_for_duplicates() {
        let m = pmodel(|l| vec![ProcessRule { user_enabled: false, ..nrule(&["a.exe"], l) }, nrule(&["a.exe"], l)]);
        assert_eq!(dups(&m), 1);
    }

    #[test]
    fn forbidden_exe_by_name() {
        let m = pmodel(|l| vec![nrule(&["Mihomo.EXE"], l)]);
        let forbidden = vec![std::path::PathBuf::from("c:\\core\\mihomo.exe")];
        assert!(validate_forbidden_exes(&m.process_routing, &forbidden).is_err());
    }
    #[test]
    fn duplicate_with_app_rule_reports_app_process() {
        let mut m = Model::default();
        m.process_routing.rules.push(ProcessRule {
            name: "ChatGPT".into(),
            app_id: Some("chatgpt".into()),
            processes: vec![ProcessEntry::name("ChatGPT.exe")],
            ..Default::default()
        });
        m.process_routing.rules.push(ProcessRule { processes: vec![ProcessEntry::name("chatgpt.exe")], ..Default::default() });
        let e = errs(&m);
        assert!(e.contains(&ValidationError::AppProcess { exe_path: "chatgpt.exe".into(), app: "ChatGPT".into() }), "{e:?}");
        assert!(!e.iter().any(|e| matches!(e, ValidationError::DuplicateProcessRule { .. })));
    }

    fn chatgpt_app_rule() -> ProcessRule {
        ProcessRule {
            name: "ChatGPT".into(),
            app_id: Some("chatgpt".into()),
            processes: vec![ProcessEntry::name("ChatGPT.exe")],
            ..Default::default()
        }
    }

    #[test]
    fn manual_path_to_app_process_name_reports_app_process() {
        let path = r"C:\Apps\chatgpt.EXE";
        let manual = ProcessRule { processes: vec![ProcessEntry::path(path)], ..Default::default() };
        for rules in [vec![chatgpt_app_rule(), manual.clone()], vec![manual, chatgpt_app_rule()]] {
            let mut m = Model::default();
            m.process_routing.rules = rules;
            let e = errs(&m);
            assert_eq!(e, vec![ValidationError::AppProcess { exe_path: path.into(), app: "ChatGPT".into() }]);
        }
    }

    #[test]
    fn app_rule_after_two_manual_duplicates_reports_app_process() {
        let manual = || ProcessRule { processes: vec![ProcessEntry::name("chatgpt.exe")], ..Default::default() };
        let mut m = Model::default();
        m.process_routing.rules = vec![manual(), manual(), chatgpt_app_rule()];
        let e = errs(&m);
        assert_eq!(e, vec![ValidationError::AppProcess { exe_path: "chatgpt.exe".into(), app: "ChatGPT".into() }]);
    }

    fn pmodel(rules: impl FnOnce(&Listener) -> Vec<ProcessRule>) -> Model {
        let mut m = Model::default();
        let l = Listener::new_default("l1".into(), 7891);
        m.process_routing.rules = rules(&l);
        m.listeners.push(l);
        m
    }

    #[test]
    fn process_rule_duplicate_path_case_insensitive() {
        let m = pmodel(|l| vec![prule("C:\\测试\\Ä.exe", l), prule("c:/测试/ä.EXE", l)]);
        let e = errs(&m);
        assert_eq!(e.len(), 1, "{e:?}");
        assert!(matches!(&e[0], ValidationError::DuplicateProcessRule { .. }));
        assert_eq!(validate(&pmodel(|l| vec![prule(" C:/a/b.exe ", l)])), Ok(()));
    }

    #[test]
    fn process_rule_without_node_or_with_missing_node_is_valid() {
        let dangling = |e: &[ValidationError]| e.iter().any(|x| matches!(x, ValidationError::DanglingRef { .. }));
        // node = None.
        let mut m = pmodel(|l| vec![prule(r"C:\a.exe", l)]);
        assert!(!dangling(&errs(&m)), "{:?}", errs(&m));
        assert_eq!(validate(&m), Ok(()));
        // node = a subscription node that does not exist.
        m.process_routing.rules[0].target = Some(RuleTarget::Node(NodeRef::Subscription {
            subscription_id: SubscriptionId("nope".into()),
            name: "n1".into(),
        }));
        assert!(!dangling(&errs(&m)), "{:?}", errs(&m));
        assert_eq!(validate(&m), Ok(()));
    }

    #[test]
    fn process_rule_rejects_relative_or_network_path() {
        for p in [
            "a.exe",
            "sub\\a.exe",
            "C:a.exe",
            "C:\\a.txt",
            "",
            "C:\\a,b.exe",
            "C:\\a;b.exe",
            r"\\srv\share\a.exe",
            "//srv/share/a.exe",
            r"\\?\C:\a.exe",
        ] {
            let e = errs(&pmodel(|l| vec![prule(p, l)]));
            assert!(
                e.iter().any(|x| matches!(x, ValidationError::InvalidExePath { .. })),
                "{p:?} should be rejected: {e:?}"
            );
        }
    }

    #[test]
    fn process_rule_rejects_core_exe() {
        let m = pmodel(|l| vec![prule("C:/Core/Mihomo.EXE", l)]);
        let forbidden = vec![std::path::PathBuf::from("C:\\Other\\x.exe"), std::path::PathBuf::from("c:\\core\\mihomo.exe")];
        let e = validate_forbidden_exes(&m.process_routing, &forbidden).unwrap_err();
        assert!(matches!(&e[0], ValidationError::InvalidExePath { .. }));
        assert_eq!(validate_forbidden_exes(&m.process_routing, &forbidden[..1]), Ok(()));
    }

    #[test]
    fn valid_model_passes() {
        let mut m = Model::default();
        m.exits.push(exit("e1"));
        let mut l = Listener::new_default("l1".into(), 7891);
        l.exit = Some(m.exits[0].id.clone());
        m.listeners.push(l);
        m.subscriptions.push(sub("s1"));
        assert_eq!(validate(&m), Ok(()));
    }

    #[test]
    fn rejects_duplicate_listener_port() {
        let mut m = Model::default();
        m.listeners.push(Listener::new_default("a".into(), 7891));
        m.listeners.push(Listener::new_default("b".into(), 7891));
        let e = errs(&m);
        assert!(
            e.iter().any(|x| matches!(x, ValidationError::PortConflict { port: 7891, with: PortConflictTarget::Listener(w) } if w == "a")),
            "{e:?}"
        );
    }

    #[test]
    fn rejects_port_equal_to_controller() {
        let mut m = Model::default();
        m.listeners.push(Listener::new_default("a".into(), 19097));
        let e = errs(&m);
        assert!(
            e.contains(&ValidationError::PortConflict { port: 19097, with: PortConflictTarget::Controller }),
            "{e:?}"
        );
    }

    #[test]
    fn rejects_duplicate_exit_name() {
        let mut m = Model::default();
        m.exits.push(exit("x"));
        m.exits.push(exit("x"));
        assert!(errs(&m).contains(&ValidationError::DuplicateName { kind: DuplicateKind::Exit, name: "x".into() }));
    }

    #[test]
    fn rejects_exit_name_equal_to_subscription_name() {
        let mut m = Model::default();
        m.exits.push(exit("x"));
        m.subscriptions.push(sub("x"));
        assert!(errs(&m).contains(&ValidationError::DuplicateName { kind: DuplicateKind::ExitOrSubscription, name: "x".into() }));
    }

    #[test]
    fn rejects_builtin_proxy_names_for_exits() {
        for n in ["DIRECT", "reject", "Reject-Drop", "pass", "Compatible", "global"] {
            let mut m = Model::default();
            m.exits.push(exit(n));
            assert!(
                errs(&m).contains(&ValidationError::InvalidName { name: n.into(), reason: NameProblem::ReservedMihomoBuiltin }),
                "{n}"
            );
        }
        let mut m = Model::default();
        m.exits.push(exit("direct-2"));
        assert_eq!(validate(&m), Ok(()));
    }

    #[test]
    fn rejects_duplicate_listener_name() {
        let mut m = Model::default();
        m.listeners.push(Listener::new_default("x".into(), 7891));
        m.listeners.push(Listener::new_default("x".into(), 7892));
        assert!(errs(&m).contains(&ValidationError::DuplicateName { kind: DuplicateKind::Listener, name: "x".into() }));
    }

    #[test]
    fn rejects_duplicate_subscription_name() {
        let mut m = Model::default();
        m.subscriptions.push(sub("x"));
        m.subscriptions.push(sub("x"));
        assert!(errs(&m).contains(&ValidationError::DuplicateName { kind: DuplicateKind::Subscription, name: "x".into() }));
    }

    #[test]
    fn rejects_slash_in_exit_and_subscription_name() {
        let mut m = Model::default();
        m.exits.push(exit("a/b"));
        m.subscriptions.push(sub("a/b"));
        assert_eq!(count_invalid(&m, "a/b"), 2);
    }

    #[test]
    fn rejects_names_starting_with_double_underscore() {
        let mut m = Model::default();
        m.exits.push(exit("__fetch"));
        m.subscriptions.push(sub("__fetch"));
        m.listeners.push(Listener::new_default("__fetch".into(), 7891));
        assert_eq!(count_invalid(&m, "__fetch"), 3);
    }

    #[test]
    fn rejects_empty_and_whitespace_names() {
        for n in ["", "  ", "	"] {
            let mut m = Model::default();
            m.exits.push(exit(n));
            m.subscriptions.push(sub(&format!("{n}{n}")));
            m.listeners.push(Listener::new_default(n.into(), 7891));
            let e = errs(&m);
            let empty = e
                .iter()
                .filter(|x| matches!(x, ValidationError::InvalidName { reason: NameProblem::Empty, .. }))
                .count();
            assert_eq!(empty, 3, "{n:?} {e:?}");
        }
    }

    #[test]
    fn validate_rejects_bad_monitor_values() {
        type Edit = fn(&mut NodeMonitorSettings);
        let cases: [(Edit, IntervalField, u32); 4] = [
            (|n| n.interval_secs = 5, IntervalField::NodeMonitorIntervalSecs, 5),
            (|n| n.fail_threshold = 4, IntervalField::NodeMonitorFailThreshold, 4),
            (|n| n.latency_limit_ms = Some(0), IntervalField::NodeMonitorLatencyLimitMs, 0),
            (|n| n.latency_limit_ms = Some(60001), IntervalField::NodeMonitorLatencyLimitMs, 60001),
        ];
        for (edit, field, value) in cases {
            let mut m = Model::default();
            edit(&mut m.settings.node_monitor);
            let e = errs(&m);
            assert!(
                e.contains(&ValidationError::IntervalOutOfRange { field: field.clone(), value }),
                "{field:?} {e:?}"
            );
        }
        for v in [None, Some(60000)] {
            let mut m = Model::default();
            m.settings.node_monitor.latency_limit_ms = v;
            assert!(validate(&m).is_ok(), "{v:?}");
        }
    }

    #[test]
    fn validate_ignores_missing_monitor_members() {
        let mut m = Model::default();
        m.settings.node_monitor.members = vec![
            ExitMember::Node(NodeRef::Subscription { subscription_id: SubscriptionId("gone".into()), name: "n".into() }),
            ExitMember::Node(mref("zz")),
        ];
        assert!(validate(&m).is_ok());
    }

    #[test]
    fn interval_bounds() {
        for (v, ok) in [
            (Some(0), false),
            (Some(525601), false),
            (None, true),
            (Some(1), true),
            (Some(525600), true),
        ] {
            let mut m = Model::default();
            m.settings.delay_test_interval_mins = v;
            let mut s = sub("s");
            s.update_interval_mins = v;
            m.subscriptions.push(s);
            let e = errs(&m);
            assert_eq!(e.is_empty(), ok, "{v:?} {e:?}");
            if !ok {
                let value = v.unwrap();
                assert!(e.contains(&ValidationError::IntervalOutOfRange {
                    field: IntervalField::DelayTestIntervalMins,
                    value
                }));
                assert!(e.contains(&ValidationError::IntervalOutOfRange {
                    field: IntervalField::SubscriptionUpdateIntervalMins { subscription: "s".into() },
                    value
                }));
            }
        }
    }

    #[test]
    fn rejects_listener_referencing_unknown_exit() {
        let mut m = Model::default();
        let mut l = Listener::new_default("a".into(), 7891);
        l.exit = Some(ExitId::new());
        m.listeners.push(l);
        assert!(errs(&m).iter().any(|x| matches!(x, ValidationError::DanglingRef { .. })));
    }

    #[test]
    fn rejects_subscription_fallback_unknown_exit() {
        let mut m = Model::default();
        let mut s = sub("s");
        s.fallback_exit = Some(ExitId::new());
        m.subscriptions.push(s);
        assert!(errs(&m).iter().any(|x| matches!(x, ValidationError::DanglingRef { .. })));
    }

    fn mnode(id: &str, name: &str, kind: ManualNodeKind) -> ManualNode {
        ManualNode { id: ManualNodeId(id.into()), name: name.into(), groups: vec![], kind }
    }
    fn proxy(raw: serde_json::Value) -> ManualNodeKind {
        ManualNodeKind::Proxy { raw }
    }
    fn ss() -> ManualNodeKind {
        proxy(serde_json::json!({"type": "ss", "name": "x"}))
    }
    fn mref(id: &str) -> NodeRef {
        NodeRef::Manual { manual_id: ManualNodeId(id.into()) }
    }
    fn gexit(name: &str, members: Vec<ExitMember>, selected: Option<NodeRef>) -> Exit {
        Exit {
            id: ExitId::new(),
            name: name.into(),
            kind: ExitKind::Group { strategy: GroupStrategy::Select, members, selected },
            interface: None,

        }
    }

    #[test]
    fn manual_node_names_unique() {
        let mut m = Model::default();
        m.manual_nodes.push(mnode("a", "x", ss()));
        m.manual_nodes.push(mnode("b", "x", ss()));
        m.node_groups.push(NodeGroup {members: vec![],  id: NodeGroupId("g1".into()), name: "g".into() });
        m.node_groups.push(NodeGroup {members: vec![],  id: NodeGroupId("g2".into()), name: "g".into() });
        let e = errs(&m);
        assert!(e.contains(&ValidationError::DuplicateName { kind: DuplicateKind::ManualNode, name: "x".into() }), "{e:?}");
        assert!(e.contains(&ValidationError::DuplicateName { kind: DuplicateKind::NodeGroup, name: "g".into() }), "{e:?}");
        let mut m = Model::default();
        m.manual_nodes.push(mnode("a", "", ss()));
        m.manual_nodes.push(mnode("b", "__x", ss()));
        assert_eq!(errs(&m).iter().filter(|x| matches!(x, ValidationError::InvalidName { .. })).count(), 2);
    }

    #[test]
    fn subscription_named_manual_rejected() {
        let mut m = Model::default();
        m.subscriptions.push(sub("手动"));
        assert!(errs(&m).contains(&ValidationError::InvalidName {
            name: "手动".into(),
            reason: NameProblem::ReservedManualPrefix
        }));
    }

    #[test]
    fn exit_named_manual_rejected() {
        let mut m = Model::default();
        m.exits.push(exit("手动"));
        assert!(errs(&m).contains(&ValidationError::InvalidName {
            name: "手动".into(),
            reason: NameProblem::ReservedManualPrefix
        }));
    }

    #[test]
    fn manual_node_ids_validated() {
        for bad in ["", "../x", "a/b", "a b", "a_b", ".", "a:b", "节点"] {
            let mut m = Model::default();
            m.manual_nodes.push(mnode(bad, "n", ss()));
            assert!(
                errs(&m).contains(&ValidationError::InvalidProxy { name: "n".into(), reason: ProxyProblem::InvalidNodeId }),
                "{bad:?}: {:?}",
                errs(&m)
            );
        }
        let mut m = Model::default();
        m.manual_nodes.push(mnode("a", "n1", ss()));
        m.manual_nodes.push(mnode("a", "n2", ss()));
        assert!(errs(&m).contains(&ValidationError::InvalidProxy { name: "n2".into(), reason: ProxyProblem::DuplicateNodeId }));
        let mut m = Model::default();
        m.manual_nodes.push(ManualNode { id: ManualNodeId::new(), name: "n".into(), groups: vec![], kind: ss() });
        m.manual_nodes.push(mnode("0f8fad5b-d9cb-469f-a165-70867728950e", "n2", ss()));
        assert!(validate(&m).is_ok(), "{:?}", errs(&m));
    }

    #[test]
    fn node_group_ids_validated() {
        let mut m = Model::default();
        m.node_groups.push(NodeGroup {members: vec![],  id: NodeGroupId("".into()), name: "g0".into() });
        m.node_groups.push(NodeGroup {members: vec![],  id: NodeGroupId("g1".into()), name: "g1".into() });
        m.node_groups.push(NodeGroup {members: vec![],  id: NodeGroupId("g1".into()), name: "g2".into() });
        let e = errs(&m);
        assert!(e.contains(&ValidationError::InvalidName { name: "g0".into(), reason: NameProblem::InvalidGroupId }), "{e:?}");
        assert!(e.contains(&ValidationError::InvalidName { name: "g2".into(), reason: NameProblem::DuplicateGroupId }), "{e:?}");
        let mut m = Model::default();
        m.node_groups.push(NodeGroup {members: vec![],  id: NodeGroupId::new(), name: "g".into() });
        assert!(validate(&m).is_ok(), "{:?}", errs(&m));
    }

    #[test]
    fn plain_id_check() {
        assert!(is_plain_id("abc-DEF-123"));
        assert!(is_plain_id(&ManualNodeId::new().0));
        for bad in ["", ".", "..", "a/b", r"a\b", "a:b", "a.b", "a_b"] {
            assert!(!is_plain_id(bad), "{bad:?}");
        }
    }

    #[test]
    fn pasted_proxy_needs_type_and_name() {
        let bad = [
            serde_json::json!({"name": "x"}),
            serde_json::json!({"type": "tailscale", "name": "x"}),
            serde_json::json!({"type": "ss"}),
            serde_json::json!({"type": " ", "name": "x"}),
            serde_json::Value::Null,
            serde_json::json!("str"),
        ];
        for raw in bad {
            let mut m = Model::default();
            m.manual_nodes.push(mnode("a", "n", proxy(raw.clone())));
            assert!(
                errs(&m).iter().any(|x| matches!(x, ValidationError::InvalidProxy { name, .. } if name == "n")),
                "{raw}"
            );
        }
        let mut m = Model::default();
        m.manual_nodes.push(mnode("a", "n", ss()));
        assert_eq!(validate(&m), Ok(()));
        // persisted default kind (Proxy with Null raw) is rejected
        let mut m = Model::default();
        m.manual_nodes.push(ManualNode { name: "d".into(), ..ManualNode::default() });
        assert!(errs(&m).iter().any(|x| matches!(x, ValidationError::InvalidProxy { .. })));
    }

    #[test]
    fn tailscale_hostname_required() {
        let mut m = Model::default();
        let mut o = TailscaleOpts::defaults_for("t");
        o.hostname = "  ".into();
        m.manual_nodes.push(mnode("a", "t", ManualNodeKind::Tailscale(o)));
        assert!(errs(&m).iter().any(|x| matches!(x, ValidationError::InvalidProxy { .. })));
        m.manual_nodes[0].kind = ManualNodeKind::Tailscale(TailscaleOpts::defaults_for("t"));
        assert_eq!(validate(&m), Ok(()));
    }

    #[test]
    fn dangling_manual_and_custom_group_refs() {
        let dangling = |m: &Model| errs(m).iter().filter(|x| matches!(x, ValidationError::DanglingRef { .. })).count();
        // Missing manual nodes and custom groups in exits stay health-state only,
        // matching subscription-side gaps.
        let mut m = Model::default();
        m.exits.push(gexit("e", vec![ExitMember::Node(mref("zz"))], None));
        assert_eq!(validate(&m), Ok(()));
        let mut m = Model::default();
        m.exits.push(gexit(
            "e",
            vec![ExitMember::Group { group: GroupRef::Custom(NodeGroupId("gz".into())) }],
            Some(mref("zz")),
        ));
        assert_eq!(validate(&m), Ok(()));
        let mut m = Model::default();
        m.exits.push(Exit { id: ExitId::new(), name: "n".into(), kind: ExitKind::Node { node: mref("zz") }, interface: None });
        assert_eq!(validate(&m), Ok(()));
        // A manual node's own `groups` list still cannot reference a non-existent group.
        let mut m = Model::default();
        let mut n = mnode("a", "n", ss());
        n.groups.push(NodeGroupId("gz".into()));
        m.manual_nodes.push(n);
        assert_eq!(dangling(&m), 1);
        // subscription-side gaps stay health-state only
        let mut m = Model::default();
        m.exits.push(gexit(
            "e",
            vec![
                ExitMember::Group { group: GroupRef::Subscription(SubscriptionId("sz".into())) },
                ExitMember::Node(NodeRef::Subscription { subscription_id: SubscriptionId("sz".into()), name: "n".into() }),
            ],
            None,
        ));
        assert_eq!(validate(&m), Ok(()));
    }

    #[test]
    fn tailscale_interface_must_match_exit() {
        let a = Some(InterfaceGuid("{A}".into()));
        let mut o = TailscaleOpts::defaults_for("t");
        o.interface = a.clone();
        let mut m = Model::default();
        m.manual_nodes.push(mnode("t", "ts", ManualNodeKind::Tailscale(o)));
        m.exits.push(gexit(
            "e",
            vec![
                ExitMember::Node(NodeRef::Subscription { subscription_id: SubscriptionId("s".into()), name: "n".into() }),
                ExitMember::Node(mref("t")),
            ],
            None,
        ));
        assert!(errs(&m).contains(&ValidationError::InterfaceMismatch { exit: "e".into(), node: "ts".into() }));
        m.exits[0].interface = a;
        assert_eq!(validate(&m), Ok(()));
    }

    #[test]
    fn validation_messages_cover_all_14_languages() {
        for lang in routa_procsvc_proto::ResolvedLanguage::ALL {
            assert!(!NameProblem::Empty.message_in(lang).trim().is_empty());
            assert!(!ProxyProblem::MissingType.message_in(lang).trim().is_empty());
            let err = ValidationError::PortConflict {
                port: 7890,
                with: PortConflictTarget::Controller,
            };
            assert!(err.message_in(lang).contains("7890"), "{lang:?}");
        }
    }
}
