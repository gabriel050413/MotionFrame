#!/bin/bash
# MagicTouch - desinstalador macOS (feche o After Effects antes)
pkill -f mt_server.py 2>/dev/null
rm -rf "$HOME/Library/Application Support/Adobe/CEP/extensions/MagicTouch" \
       "$HOME/Library/Application Support/Adobe/CEP/extensions/MotionFrame"
read -r -p "Apagar tambem ~/MagicTouch (outros, downloads, modelos de IA)? [s/N] " a
if [ "$a" = "s" ] || [ "$a" = "S" ]; then rm -rf "$HOME/MagicTouch"; fi
echo "Pronto. A extensao foi removida do After Effects."
