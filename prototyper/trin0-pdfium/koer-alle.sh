#!/bin/bash
# Kører prototypen på hele korpus og tjekker resultatet. Ingen sletning.
cd "$(dirname "$0")"; mkdir -p ud log
run() { f=$1; shift; b=$(basename "$f" .pdf); node proto.mjs edit "$f" "ud/$b" "$@" > "log/$b-edit.json" 2>&1; echo "$b edit exit=$?"; }
run korpus/01-almindelig-tekst.pdf --find "Linje tre" --replace "Linje tre RETTET æøå"
run korpus/02-subset-font.pdf --find "Rediger mig" --replace "Rettet: æøå xyz QW"
run korpus/03-tagged.pdf --find "Rediger mig" --replace "Rettet afsnit"
run korpus/04-signeret.pdf --find "Linje tre" --replace "Linje tre RETTET"
run korpus/05a-krypteret-ejer-aes256.pdf
run korpus/05b-krypteret-bruger-aes128.pdf --password bruger123 --find "Linje tre" --replace "Linje tre RETTET"
run korpus/06-billeder-figurer.pdf
node proto.mjs undo-test korpus/06-billeder-figurer.pdf > log/06-undo.json 2>&1; echo "undo exit=$?"
