#!/bin/sh
set -eu
[ "${VERCEL_ENV:-preview}" = preview ] || exit 1
unset VITE_SUPABASE_URL VITE_SUPABASE_ANON_KEY
cd toy-store-inventory
demo=$(mktemp -d ./demo.XXXXXX)
trap 'rm -rf "$demo"' EXIT
cp -R src "$demo/"
sed -i.bak -e "s/useState('general')/useState('secciones')/" -e "s/].map(tab => (/].filter(tab => tab.id === 'secciones').map(tab => (/" "$demo/src/pages/Settings.jsx"
mkdir "$demo/public"
cp -R public/fonts public/hero.webp public/og-image.jpg public/email-product-placeholder.png "$demo/public/"
cp ../preview/index.html ../preview/main.jsx "$demo/"
cp ../preview/mock.mjs "$demo/src/services/db.js"
cp ../preview/mock.mjs "$demo/src/lib/supabaseClient.js"
cp ../preview/mock.mjs "$demo/src/contexts/AuthContext.jsx"
cp ../preview/mock.mjs "$demo/src/hooks/useToast.js"
node_modules/.bin/vite build "$demo" --outDir ../dist --emptyOutDir
