; Inno Setup: the Windows installer (for one user, no administrator needed)
;   iscc /DVersion=0.1.0 packaging\windows.iss
#ifndef Version
  #define Version "0.0.0"
#endif
[Setup]
AppId={{7C0E6B0B-5B0F-4C57-9E0B-1F6B5E2B9A41}
AppName=Paper Lib
AppVersion={#Version}
AppPublisher=Paper Lib
AppPublisherURL=https://github.com/Florian-Barthel/paper_lib
DefaultDirName={autopf}\Paper Lib
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
SetupIconFile=icon.ico
UninstallDisplayIcon={app}\Paper Lib.exe
OutputDir=..\dist
OutputBaseFilename=Paper-Lib-{#Version}-windows-setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes

[Tasks]
Name: desktopicon; Description: "{cm:CreateDesktopIcon}"; Flags: unchecked

[InstallDelete]
Type: filesandordirs; Name: "{app}\_internal"

[Files]
Source: "..\dist\Paper Lib\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{autoprograms}\Paper Lib"; Filename: "{app}\Paper Lib.exe"
Name: "{autodesktop}\Paper Lib"; Filename: "{app}\Paper Lib.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Paper Lib.exe"; Description: "{cm:LaunchProgram,Paper Lib}"; Flags: nowait postinstall skipifsilent
