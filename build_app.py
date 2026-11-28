#!/usr/bin/env python3
"""Builds index.html for the member web app from the council page source.
Usage: python3 build_app.py <path to the council page source html>"""
import sys
src = open(sys.argv[1], encoding='utf-8').read()
old = "Live answers only work when this page is opened inside Claude. Click the PMO question about 70 active projects on the left to play the prepared session."
assert src.count(old) == 1
src = src.replace(old, "Sign in at the bottom right to ask your own question. Or click the PMO question about 70 active projects on the left to play the prepared session.")
# partner emails are never shipped in the page source
assert src.count("const PF_DOMAIN = 'synergies4.com';") == 1
src = src.replace("const PF_DOMAIN = 'synergies4.com';", "const PF_DOMAIN = '';")
head = ('<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">\n</head>\n<body>\n'
        '<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.js"></script>\n'
        '<script src="/app-shim.js"></script>\n')
open('index.html', 'w', encoding='utf-8').write(head + src + '\n</body>\n</html>\n')
print('index.html written,', len(src) // 1024, 'KB')
