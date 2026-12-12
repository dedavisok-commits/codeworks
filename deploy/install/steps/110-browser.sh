# ---- Chrome and an invisible screen, for CodeWorks' Browser window (x11vnc shows it for Take the wheel) ----
begin browser
add_key https://dl.google.com/linux/linux_signing_key.pub /usr/share/keyrings/google-chrome.gpg
echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main" > /etc/apt/sources.list.d/google-chrome.list
apt_update
apt_get install google-chrome-stable xvfb x11vnc
