; مثبّت تطبيق الكاشير لويندوز (Inno Setup 6)
; يُبنى عبر build-cashier-installer.bat — لا تشغّله يدويًا

#ifndef AppVersion
  #define AppVersion "1.0.0"
#endif
#define AppName "Zimam"
#define AppNameAr "زمام - الكاشير"
#define AppExe "pos_cashier.exe"

[Setup]
AppId={{6F3A2B1C-9D4E-4C7A-8B21-5E0F7A1C3D90}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher=POS
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
; بدون صلاحيات مدير افتراضيًا (يُثبَّت للمستخدم الحالي)، مع خيار التثبيت لكل المستخدمين
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
OutputDir=output
OutputBaseFilename=Zimam-Cashier-Setup-{#AppVersion}
SetupIconFile=..\cashier_app\windows\runner\resources\app_icon.ico
#if FileExists(SourcePath + "wizard-large.bmp")
WizardImageFile=wizard-large.bmp
WizardSmallImageFile=wizard-small.bmp
#endif
UninstallDisplayIcon={app}\{#AppExe}
UninstallDisplayName={#AppNameAr}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
; إغلاق الكاشير تلقائيًا عند التحديث
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "arabic"; MessagesFile: "compiler:Languages\Arabic.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"
Name: "startup"; Description: "تشغيل الكاشير تلقائيًا عند بدء ويندوز"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "..\cashier_app\build\windows\x64\runner\Release\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
; مكتبات Visual C++ بجانب البرنامج حتى يعمل على أجهزة لا تحتويها
Source: "vcredist\*.dll"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\{#AppNameAr}"; Filename: "{app}\{#AppExe}"
Name: "{autodesktop}\{#AppNameAr}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon
Name: "{userstartup}\{#AppNameAr}"; Filename: "{app}\{#AppExe}"; Tasks: startup

[Run]
Filename: "{app}\{#AppExe}"; Description: "{cm:LaunchProgram,{#AppNameAr}}"; Flags: nowait postinstall skipifsilent

; ملاحظة: بيانات الكاشير (الطلبات غير المرسلة وربط الجهاز) في %LOCALAPPDATA%\POS Cashier
; ولا تُحذف عند إلغاء التثبيت، حتى لا تضيع مبيعات لم تتزامن.
