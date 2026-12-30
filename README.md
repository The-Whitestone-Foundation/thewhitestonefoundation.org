[![Deploy to xmit](https://github.com/The-Whitestone-Foundation/thewhitestonefoundation.org/actions/workflows/xmit-deploy.yml/badge.svg?branch=main)](https://github.com/The-Whitestone-Foundation/thewhitestonefoundation.org/actions/workflows/xmit-deploy.yml)
[![Whitestone Posts](https://github.com/The-Whitestone-Foundation/thewhitestonefoundation.org/actions/workflows/omglol-post.yml/badge.svg?branch=main)](https://github.com/The-Whitestone-Foundation/thewhitestonefoundation.org/actions/workflows/omglol-post.yml)
[![Water Main](https://github.com/The-Whitestone-Foundation/thewhitestonefoundation.org/actions/workflows/water-main.yml/badge.svg?branch=main)](https://github.com/The-Whitestone-Foundation/thewhitestonefoundation.org/actions/workflows/water-main.yml)
# The Whitestone Foundation Website

This repository contains the source code for The Whitestone Foundation website, built with Eleventy (11ty) and managed via [Pages CMS](https://pagescms.org/).

A project develop by [Adam Dj Brett](https://adamdjbrett.com)

## Embedded publication releases

The site includes [`knowledge-as-infrastructure`](https://github.com/The-Whitestone-Foundation/knowledge-as-infrastructure) as a pinned Git submodule and publishes it at `/publications/okf-knowledge-context/`.

Clone the complete site with `git clone --recurse-submodules`, or initialize an existing clone with `git submodule update --init --recursive`.

To release a publication update:

1. Merge and push the publication changes to its `main` branch.
2. In this repository, run `git submodule update --remote vendor/knowledge-as-infrastructure` and commit the updated submodule pointer.
3. Push the foundation branch, verify the Netlify deploy preview, and merge it.

## Water Main feed and Mastodon bot

`.github/workflows/water-main.yml` runs twice a day:

1. `scripts/water-main-build.sh` builds the five family sites from their GitHub repositories (the two Substacks are read live).
2. `scripts/water-main-crawl.mjs` collects posts and pages from the Whitestone family of sites into `src/_data/watermain.json`, published as `/feed/water-main.xml`. Which sites and pages count is set in `SITES` at the top of the script.
3. `scripts/water-main-post.mjs` queues the next week of posts for [@whitestone@beep.town](https://beep.town/@whitestone) in Mastodon's scheduled posts, starting 2027-01-01. Times, window and start date are constants at the top.

It needs the repository secret `MASTODON_ACCESS_TOKEN` (scopes `read:statuses` and `write:statuses`). Run the workflow by hand with **dry_run** to preview without posting. The account is the record of what has gone out: deleting a bot post puts that item back in the queue.

Each #ICYMI post reads `#ICYMI Title`, then three tags, then the link. `.github/workflows/omglol-post.yml` copies them from beep.town to Bluesky and status.lol within two hours of going out (`scripts/omglol-post.mjs`).

### Project and Help

Need help or have project ?? Contact Me
+ https://adamdjbrett.com
+ info@adamdjbrett.com

---

## 🛠 Project Structure

### Page Configurations
All list-page settings (index, authors list, archive titles, and descriptions) are managed through:
- **Location**: `content/page-setup/`
- **File Types**: `.njk` or `.md`
- **Purpose**: Controlling list layouts, SEO titles, and page-specific metadata.

### Content & Data
Dynamic content and global site data are managed through Pages CMS using `.pages.yml`:
- **Blog Posts**: Managed in `content/posts/`
- **Author Profiles**: Managed in `content/authors/`
- **Site Metadata**: Managed in `_data/metadata.yaml`
- **Panelists & Team**: Managed in `_data/panelists.yaml` and `_data/team.yaml`
- **Videos**: Managed in `_data/videos.yaml`

---

## 🖼 Image Credits

- Homepage hero image (`/images/getty-images-ZBuxbdFzh2c-unsplash.webp`): photo by [Getty Images](https://unsplash.com/@gettyimages) on [Unsplash](https://unsplash.com/). Licensed under the Unsplash+ License.
- Explore Wild Globalization card image (`/images/getty-images-NANjlLsEuXo-unsplash0web.webp`): photo by [Getty Images](https://unsplash.com/@gettyimages) on [Unsplash](https://unsplash.com/). Licensed under the Unsplash+ License.
- Full image credits for the site are published at [thewhitestonefoundation.org/credits.txt](https://thewhitestonefoundation.org/credits.txt).

---

### Project and Help

Need help or have project ?? Contact Me
+ https://adamdjbrett.com
+ info@adamdjbrett.com
