# Whitestone omg.lol theme

Styles for the `whitestone` omg.lol address, matching thewhitestonefoundation.org
(palette and fonts copied from `src/static/assets/css/index.css`; change them there and here together).

| File | Where it goes | How |
|---|---|---|
| `wordwrap.css` | wordwrap.lol/_/settings > Custom CSS (Layout: Letter, Colors: Default, Font: Serif) | browser only, no API |
| `profile.md` | home.omg.lol/address/whitestone/web > Editor | API `POST /address/whitestone/web` |
| `profile.css` | same page > Custom CSS (Theme: Default) | browser only |
| `weblog-template.html` | weblog > Main Template | API `POST /address/whitestone/weblog/template` |
| `weblog-page-template.html` | weblog > Page Template (keep the `Type: Template` front matter or it saves as a post) | browser only |
| `weblog-style.html` | the `<style>` block both weblog templates embed | reference copy |
| `nav.html` | head field of profile, WordWrap Scripts, statuslog, and inside both weblog templates (the nav now lists Pics) | browser only |
| `pics-template.html` | home.omg.lol/address/whitestone/pics/template (enable custom template) | browser only |
| `statuslog.css` | statuslog > Edit your bio and page style | browser only |

Profile picture / favicon: upload `src/static/images/whitestone-logo-square-transparent.svg`
(`POST /address/whitestone/pfp`, raw SVG body). It also replaces the "W" avatar on WordWrap.

`now.md` goes in the Now Page editor (it inherits the profile CSS and head).
Not styleable: Pastebin, PURLs.
