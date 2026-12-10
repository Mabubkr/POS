@echo off
rem الفحص المحلي بدل GitHub Actions. أمثلة:
rem   local-ci                 كل شيء
rem   local-ci --changed       ما تغيّر فقط عن origin/main
rem   local-ci --only=backend  مجموعة محددة (backend, dashboard, e2e, cashier, live)
chcp 65001 >nul
node "%~dp0scripts\local-ci.cjs" %*
