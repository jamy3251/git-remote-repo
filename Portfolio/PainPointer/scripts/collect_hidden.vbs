' 예약 수집을 창 없이 실행한다. 작업 스케줄러가 대화형 로그온으로 돌 때 cmd 창이 떠서,
' 사용자가 창을 닫으면 수집이 중간에 끊겼다(2026-11-28, 종료 코드 0xC000013A).
' 사용: wscript.exe //B //Nologo scripts\collect_hidden.vbs  (종료 코드를 그대로 돌려준다)
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "D:\Projects\Portfolio\PainPointer"
py = "C:\Users\User\AppData\Local\Programs\Python\Python311\python.exe"
cmd = "cmd /c ""echo [%date% %time%] collect start >> data\logs\collect.out && " & _
      py & " -u -m painpointer collect --delay 1.0 >> data\logs\collect.out 2>&1"""
rc = sh.Run(cmd, 0, True)
WScript.Quit rc
