#!/usr/bin/env bash
# Builds each family site from its GitHub repository into <folder>/<host>, so the crawler
# reads their sitemaps, feeds and pages from disk. Cloudflare challenges GitHub's runners,
# so the live sites cannot be relied on. Usage: water-main-build.sh <folder>
set -uo pipefail

mkdir -p "$1"
out=$(cd "$1" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Each repository is named after its host, except jcrt.org and esthesis.org.
for site in thewhitestonefoundation.org=thewhitestonefoundation.org \
	thenewpolis.com=thenewpolis.com \
	journal.thenewpolis.com=journal.thenewpolis.com \
	jcrt.org=jcrt-v2 \
	esthesis.org=esthesis-v2; do
	host=${site%=*}
	repo=${site#*=}
	echo "::group::$host from GitHub"
	rm -rf "${out:?}/$host"
	if git clone --quiet --depth 1 "https://github.com/The-Whitestone-Foundation/$repo.git" "$work/$host" &&
		(cd "$work/$host" &&
			npm ci --no-audit --fund=false --loglevel=error &&
			ELEVENTY_ENV=production SITE_URL="https://$host" SKIP_IMAGE_PROCESSING=1 \
				NODE_OPTIONS=--max-old-space-size=4096 npx eleventy --quiet &&
			test -f _site/sitemap.xml &&
			mv _site "$out/$host"); then
		echo "::endgroup::"
	else
		echo "::endgroup::"
		# The crawler then tries the live site and fails the run if that is refused.
		echo "::warning::Could not build $host from GitHub"
	fi
	rm -rf "${work:?}/$host"
done
