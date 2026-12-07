@echo off
REM Copiá este archivo como iniciar-impresora.bat y completá los datos.
REM (iniciar-impresora.bat NO se sube a git: tiene la contraseña)
set TTR_ENV=prod
set TTR_EMAIL=impresora@tudominio.com
set TTR_PASSWORD=PONER_LA_CONTRASENA
cd /d "%~dp0"
node printer.js
pause
