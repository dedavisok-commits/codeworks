---
id: door
title: The door (installing CodeWorks on your own server)
kind: feature
covers:
  - server/src/lib/door.ts
  - server/src/cli/door.ts
  - server/src/lib/installSteps.ts
keywords: door, install, installer, standalone, own server, ubuntu, tailscale, tailnet, ssh, ssh tunnel, port forwarding, localhost, cloudflare, cloudflare tunnel, cloudflare access, private network, first account, password, codeworks-setup, codeworks-door, codeworks-install, door check, door stamp, certificate, 503, apache, firewall, ufw
edition: clean
stamp: b3a2df97ad9e
---
# The door (installing CodeWorks on your own server)

The **door** is the one way into a CodeWorks server from outside it. Nothing on the internet reaches CodeWorks except through it, and behind every door CodeWorks still asks for your password. When you install CodeWorks on your own Ubuntu server, you pick one of three doors:

- **Tailscale**: CodeWorks is reached only from your own tailnet (the private network of your devices in your own Tailscale account), at `https://<your server's tailnet name>:743`. Best for most people: no open ports, a real padlock, and every device of yours that is signed in to Tailscale can use it.
- **SSH tunnel**: CodeWorks is reached only through an SSH tunnel from your own computer, at `http://localhost:7443` once the tunnel is open. No extra account at all; you need SSH access to the server.
- **Cloudflare**: through your own Cloudflare Tunnel and Cloudflare Access (Sign in with Google), at an address under your own domain. You set those up in your own Cloudflare account first.

Your first account is made on the server's command line, never on a web page: no page of CodeWorks can make it.

## How to open it

There is no window for the door: it is set up when CodeWorks is installed, and checked on every visit. To install:

1. Get the clean CodeWorks package (a `.tar.gz` file) onto your Ubuntu 26.04 server and unpack it: `tar -xzf codeworks-clean-<version>.tar.gz`.
2. Run the installer that came in it, as root, with the door you picked: `sudo bash codeworks/codeworks-install --door tailscale --package codeworks-clean-<version>.tar.gz` (or `--door ssh`, or `--door cloudflare` with your Cloudflare values; `--help` lists everything).
3. At its end it asks for your CodeWorks password (twice, not shown as you type). Or set it later: `sudo codeworks-setup password`.
4. Open CodeWorks through the door (below) and sign in with that password: the [Welcome page](help:welcome) carries on with Sign in to Claude and your first name.

## Walkthrough

1. **Tailscale door.** The installer installs Tailscale and, if the server isn't signed in yet, prints an address: open it and sign in to your own Tailscale account. In your tailnet's admin console, on its DNS page, MagicDNS and HTTPS certificates must be on (the installer says so if they aren't). Then open `https://<server name>.<your tailnet>.ts.net:743` from any device signed in to the same tailnet.
2. **SSH-tunnel door.** Give the installer the account you sign in to the server with: `--ssh-user <you>` (without it, the account that ran `sudo`). If this server's SSH has port forwarding turned off, the installer turns it on for that one account only, only for the tunnel's direction (`ssh -L`) and only to the door's two ports (743 and 744), and says exactly what it changed; every other account keeps the server's own setting. If the server's SSH settings already have a `Match` block for that account, it changes nothing and tells you the two lines to add yourself. On your own computer, open the tunnel and keep it open while you work: `ssh -L 7443:127.0.0.1:743 -L 7444:127.0.0.1:744 <you>@<your server>`. Then open `http://localhost:7443` in Chrome, Edge or Firefox. Keep those port numbers (7443 and 7444 on your computer, 743 and 744 on the server): CodeWorks only answers to its own address.
3. **Cloudflare door.** Make a Cloudflare Tunnel and two Access applications (one for CodeWorks' address, one for its preview address) in your own Cloudflare account, save the Tunnel's key in a file only root can read, and give the installer `--cf-team`, `--cf-email`, `--cf-app-host`, `--cf-app-aud`, `--cf-preview-host`, `--cf-preview-aud` and `--cf-tunnel-token-file`. Then open your address and click Sign in with Google.
4. **Your first account.** `sudo codeworks-setup password` asks for your password twice (12 characters or more). Every CodeWorks sign-in ends when it is set. Forgot it? `sudo codeworks-setup password --replace` sets a new one.
5. **Check the door** whenever you like: `sudo codeworks-door check`. It says "the … door is shut to everything but its own way in", or lists each thing that is wrong. `sudo codeworks-door status` shows the kind of door, its addresses and what listens.

## What each part does

- **The installer** (`codeworks-install`): is for a fresh Ubuntu server. It refuses a server that already runs a CodeWorks set up another way (one whose service is not the clean edition's), is a rented CodeWorks server, or already serves websites (it sets Apache's ports and turns the firewall on). It checks the package (and its sha256 with `--sha256`), sets up the door and the firewall, installs Node, Claude Code and what you picked with `--with` (lamp, claude, browser, codeserver, extras), puts CodeWorks in `/opt/codeworks`, and runs the door check. It never installs OpenClaw, and it is safe to run again with the same door. Its log is `/var/log/codeworks-install.log`.
- **The firewall** (ufw): SSH stays open on every port it listens on (the installer reads them from SSH itself, so a server whose SSH uses another port keeps its way in), and for Tailscale the door's two ports are open to the tailnet only. A firewall that was already on keeps its own rules and defaults. One that was off is turned on, denying everything else, only when nothing else on the server listens on a public address; otherwise the installer stops and lists what would be cut off.
- **The door's ports on the server:** 743 and 744, below 1024, where only root can listen. No other account on the server (a web project's own user, a session's programs) can put a listener of its own there, not even while Apache restarts, so none can catch visits meant for CodeWorks. CodeWorks also refuses every visit while anything not run by root listens on them.
- **The door stamp:** behind a Tailscale or SSH door, Apache adds a secret to every visit it passes on (one for CodeWorks, another for its preview address). Only Apache holds the secret (`/etc/apache2/codeworks-door-secret.conf`, readable by root only); CodeWorks keeps only a scrambled copy of it. A visit without it is refused.
- **What CodeWorks checks on every visit**, before anything else: the stamp, that the visit came from Apache itself (not a program on the server talking to CodeWorks directly), and that the address is the door's own (so a web page that points its own name at your server gets nothing). Behind Cloudflare it checks Cloudflare Access's signed pass instead.
- **Fails closed:** a missing or broken door setting (`/etc/codeworks/door.json`, readable by everyone, changeable by root only), or the door's ports listening wider than the door allows, makes every visit answer "This CodeWorks isn't set up to be reached yet" or "… is open wider than its settings allow" (503) until it is fixed. CodeWorks looks at what listens at most once a minute.
- **Programs only:** the addresses Claude Code's sessions and the editor use to talk to CodeWorks (`/api/hooks`, `/api/mod/…`, `/api/editor/…`) refuse anything that came through a door, whatever the door: Apache refuses them, and CodeWorks refuses them again itself.
- **Sign-in tries:** 5 wrong tries from one address, or 20 from all together, lock the sign-in for 15 minutes (Signing in). Behind Tailscale each of your devices counts on its own (Apache drops any address a visitor writes in itself and adds the real one); through an SSH tunnel every visit counts as one (the server itself).
- **The certificate** (Tailscale door): made by Tailscale for your server's tailnet name and renewed every week by a timer.

## Tips and limits

- **What a Claude session on the same server can still do.** Sessions run as the server's working user, who can use sudo, so a session can read the door's secret, change Apache or the door's settings: nothing in the door stops a session that uses sudo. What the door closes is the way a session's own programs could get in without sudo. A PHP page that Apache runs inside its own process (mod_php) runs as Apache, so it can get past the check "came from Apache" too.
- **SSH-tunnel door:** every sign-in through it comes from the server itself (127.0.0.1), so all of them share one count of wrong tries. Any program or account on the server can reach the door the way your tunnel does, and so can use up that count: 5 wrong tries lock the sign-in for 15 minutes (a denial of service, again and again if it keeps trying). It can never get past your password. If that matters to you, pick the Tailscale door, where each device counts on its own.
- **Tailscale door:** every machine your tailnet lets reach the server reaches its door, and, because of a rule of Tailscale's own, every port of the server. If others share your tailnet (a class, a team), use your tailnet's access policy to keep them away from the server.
- **Safari** with the SSH-tunnel door isn't checked yet; use Chrome, Edge or Firefox.
- **Changing the door** is a new install, not a second run: the installer refuses another kind of door on a server that has one.
- **A rented server** (one someone set up for you) keeps its own door and is never changed by this installer.

## Related

- [Welcome page](help:welcome)
- Signing in
- [Preview window](help:preview)
