# ---- PHP 8.5 (php-fpm) and MariaDB ----
begin lamp
# PHP 8.5 comes from Ubuntu's own archive when it has it, else from the widely used PHP packages archive.
if ! apt-cache show php8.5-fpm >/dev/null 2>&1; then
  apt_get install software-properties-common
  retry add-apt-repository -y ppa:ondrej/php
  apt_update
fi
apt_get install php8.5-fpm php8.5-cli php8.5-mysql php8.5-curl php8.5-mbstring php8.5-xml php8.5-zip php8.5-gd php8.5-intl php8.5-sqlite3
a2enmod -q proxy_fcgi setenvif
a2enconf -q php8.5-fpm
systemctl enable --now php8.5-fpm
systemctl restart apache2
apt_get install mariadb-server
printf '[mysqld]\nbind-address = 127.0.0.1\n' > /etc/mysql/mariadb.conf.d/99-codeworks.cnf
systemctl enable mariadb
systemctl restart mariadb
# The working user gets a database login that needs no password: it is checked against the Linux user, from inside the server.
mariadb -e "CREATE USER IF NOT EXISTS 'dev'@'localhost' IDENTIFIED VIA unix_socket; GRANT ALL PRIVILEGES ON *.* TO 'dev'@'localhost' WITH GRANT OPTION; DROP DATABASE IF EXISTS test; DROP USER IF EXISTS ''@'localhost'; FLUSH PRIVILEGES;"
