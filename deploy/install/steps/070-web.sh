# ---- Apache: the front door for CodeWorks and for web projects, listening on this server only ----
begin web
apt_get install apache2
printf 'Listen 127.0.0.1:80\n' > /etc/apache2/ports.conf
printf 'ServerTokens Prod\nServerSignature Off\nTraceEnable Off\n' > /etc/apache2/conf-available/codeworks-hardening.conf
a2enconf -q codeworks-hardening
a2enmod -q proxy proxy_http proxy_wstunnel headers rewrite remoteip
systemctl enable apache2
systemctl restart apache2
