PID=$(systemctl show -p MainPID --value web-entryinfinity.service)
echo "mainpid=$PID"
echo "cwd=$(readlink /proc/$PID/cwd)"
echo "start=$(ps -o lstart= -p $PID)"
echo "cmdline=$(tr '\0' ' ' < /proc/$PID/cmdline)"
echo "workingdir=$(systemctl show -p WorkingDirectory --value web-entryinfinity.service)"
ls -l /etc/systemd/system/web-entryinfinity.service*
