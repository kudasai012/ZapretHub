; Сценарий установщика: поиск прежней установки и уборка данных при удалении.
;
; Зачем свои макросы. Программа до 1.0.6 ставилась Inno Setup'ом — в любую
; папку, которую человек выбрал сам. Новая сборка обязана встать ровно туда
; же: иначе на диске остаются две программы, и при входе в Windows стартует
; прежняя. customInit ищет прежнюю папку и подставляет её вместо умолчания.
;
; Чистка при удалении — отдельная история: программа держит компоненты и
; настройки в %APPDATA%\ZapretHub (так говорит paths.ts), а прежняя сборка
; убирала %LOCALAPPDATA%\ZapretHub — пустое место. Человек удалял программу,
; а скачанный zapret со списками оставался на диске. Теперь деинсталлятор
; убирает настоящую папку данных и прежнюю раскладку components рядом с exe.
;
; В проходе деинсталлятора (BUILD_UNINSTALLER) макросы установки никем не
; вызываются — и не должны собираться: функция без единого вызова даёт
; предупреждение 6010, а сборка считает предупреждения ошибками (-WX).

!ifndef BUILD_UNINSTALLER

; --- «Обновить» вместо «Установить», когда прежняя версия уже стоит --------
;
; customInit находит прежнюю установку и выставляет $zhUpdate. Странице
; выбора папки (она же последняя перед установкой) велим показать кнопку
; честно: не «Установить», а «Обновить». Крючок ложится на первую MUI-
; страницу сценария — это и есть выбор папки; MUI сбрасывает крючок после
; первой страницы, поэтому других он не коснётся.
;
; Текст без LangString: наш файл включается раньше языковых определений, и
; констант языков на этом этапе ещё нет. Выбираем по $LANGUAGE в момент
; показа: 1049 — русский. Файл сохранён с BOM, чтобы Unicode-установщик
; прочёл кириллицу правильно.
!include WinMessages.nsh

Var /GLOBAL zhUpdate
; Куда встала прежняя версия: при обновлении путь менять нельзя, поэтому
; держим его отдельно — на выходе со страницы путь возвращается сюда же.
Var /GLOBAL zhPrevDir

Function zhDirectoryShow
  StrCmp $zhUpdate "1" 0 done
  ; Кнопка называется честно: это обновление, а не новая установка.
  GetDlgItem $0 $HWNDPARENT 1
  StrCmp $LANGUAGE 1049 russian
  SendMessage $0 ${WM_SETTEXT} 0 "STR:Update"
  Goto button_done
  russian:
  SendMessage $0 ${WM_SETTEXT} 0 "STR:Обновить"
  button_done:
  ; Поле пути и «Обзор» гасим: обновление встаёт поверх прежней версии, иначе
  ; на диске осталось бы две копии программы, и стартовала бы прежняя.
  ; Переменные $mui.DirectoryPage.* здесь недоступны (наш include идёт раньше
  ; страниц), поэтому контролы находим сами: диалог страницы — дочерний
  ; #32770, поле пути — 1019, «Обзор» — 1001 (раскладка MUI2).
  FindWindow $1 "#32770" "" $HWNDPARENT
  GetDlgItem $2 $1 1019
  EnableWindow $2 0
  GetDlgItem $2 $1 1001
  EnableWindow $2 0
  done:
FunctionEnd

Function zhDirectoryLeave
  ; Путь при обновлении не обсуждается: возвращаем найденный, что бы ни
  ; успело случиться со страницей.
  StrCmp $zhUpdate "1" 0 done
  StrCpy $INSTDIR $zhPrevDir
  done:
FunctionEnd

!define MUI_PAGE_CUSTOMFUNCTION_SHOW zhDirectoryShow
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE zhDirectoryLeave

; Наша ли это папка: путь ждём в $9, ответ пишем в $8 ("1" — наша).
; Путь не трогаем: однажды ответ записали в тот же регистр, и найденная
; папка превратилась в цифру «1» — установщик ушёл ставиться в «1».
Function zhIsOurFolder
  StrCpy $8 "0"
  IfFileExists "$9\components\zapret-discord-youtube\*" 0 +2
    StrCpy $8 "1"
  StrCmp $8 "1" done
  IfFileExists "$9\Zapret Hub.exe" 0 +2
    StrCpy $8 "1"
  StrCmp $8 "1" done
  IfFileExists "$9\ZapretHub.exe" 0 +2
    StrCpy $8 "1"
  done:
FunctionEnd

; Ищем, где стоит прежняя программа. Ответ — в $R0: путь или пусто.
;
; Порядок: своя запись (её пишет customInstall этой же сборки), затем запись
; electron-builder прежних сборок, затем любые записи деинсталляции в обеих
; половинах реестра (32-битная Inno уходила в Wow6432Node), в конце — запись
; Inno про путь программы. Каждый кандидат проверяется zhIsOurFolder: чужая
; папка не должна стать нашей установкой.
Function zhFindPreviousInstall
  Push $0
  Push $1
  Push $2
  StrCpy $R0 ""

  ; --- 1. своя запись ---
  SetRegView 64
  ReadRegStr $9 HKLM "Software\Zapret Hub" "InstallDir"
  StrCmp $9 "" try_guid
  Call zhIsOurFolder
  StrCmp $8 "1" found

  try_guid:
  ; --- 2. запись electron-builder прежних сборок ---
  ReadRegStr $9 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}" "InstallLocation"
  StrCmp $9 "" try_uninstall_keys
  Call zhIsOurFolder
  StrCmp $8 "1" found

  try_uninstall_keys:
  ; --- 3. любые записи деинсталляции, обе половины реестра ---
  StrCpy $2 0
  regview_loop:
    StrCmp $2 0 view64
    SetRegView 32
    Goto keys
    view64:
    SetRegView 64
    keys:
    StrCpy $0 0
    key_loop:
      EnumRegKey $1 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall" $0
      StrCmp $1 "" next_view
      ReadRegStr $9 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\$1" "InstallLocation"
      StrCmp $9 "" next_key
      Call zhIsOurFolder
      StrCmp $8 "1" found
      next_key:
      IntOp $0 $0 + 1
      Goto key_loop
    next_view:
      IntOp $2 $2 + 1
      StrCmp $2 2 try_app_path
      Goto regview_loop

  try_app_path:
  ; --- 4. запись Inno про путь программы, без записи деинсталляции ---
  SetRegView 64
  ReadRegStr $9 HKLM "Software\Zapret Hub\Inno Setup: App Path" "ZapretHub"
  StrCmp $9 "" out
  Call zhIsOurFolder
  StrCmp $8 "1" found
  Goto out

  found:
  StrCpy $R0 $9
  out:
  SetRegView 64
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; Нашлась прежняя установка — ставимся ровно в неё.
!macro customInit
  StrCpy $zhUpdate "0"
  Call zhFindPreviousInstall
  StrCmp $R0 "" done
    StrCpy $INSTDIR $R0
    StrCpy $zhPrevDir $R0
    ; прежняя версия стоит — это обновление: кнопка так и называется, а путь
    ; уже не выбирается (см. zhDirectoryShow/zhDirectoryLeave)
    StrCpy $zhUpdate "1"
  done:
!macroend

; Запоминаем, куда встали: следующая установка найдёт путь здесь же.
!macro customInstall
  SetRegView 64
  WriteRegStr HKLM "Software\Zapret Hub" "InstallDir" "$INSTDIR"
!macroend

!endif ; BUILD_UNINSTALLER

!macro customUnInit
!macroend

!macro customUnInstall
  ; Данные программы: paths.ts кладёт их в app.getPath('appData')\ZapretHub.
  RMDir /r "$APPDATA\ZapretHub"
  ; Прежняя раскладка: компоненты лежали рядом с программой.
  RMDir /r "$INSTDIR\components"
  ; Свою запись снимаем.
  SetRegView 64
  DeleteRegKey HKLM "Software\Zapret Hub"
  ; Автозапуск: запись в Run и метка диспетчера задач уходят вместе с
  ; программой — в списке автозагрузки не остаётся и выключенного призрака.
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "ZapretHub"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "ZapretHub"
  ; И задача-подъёмник прав из планировщика.
  ExecWait '"$SYSDIR\schtasks.exe" /delete /tn ZapretHub /f'
!macroend
