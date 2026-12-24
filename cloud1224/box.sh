#!/usr/bin/env bash
# Temporary, never merged. A sealed box: NAME.enc is the file (AES-256), NAME.key its one-time
# password, encrypted to somebody's public key. The password is never written to disk.
#   box.sh seal FILE PUBKEY NAME       box.sh open NAME PRIVKEY FILE
# A big file that a later run needs again is locked with a password that only comes in a sealed box:
#   box.sh lock FILE PASSFILE NAME     box.sh unlock NAME PASSFILE FILE
#   box.sh wait NAME                   box.sh send FOLDER MESSAGE   (commit and push a folder)
set -euo pipefail
umask 077
oaep=(-pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256)
aes=(-aes-256-cbc -pbkdf2 -iter 200000 -md sha256)
pull() { git pull -q --rebase origin "${BRANCH:?}" 2>/dev/null; }
case "$1" in
  seal)
    pass=$(openssl rand -hex 32)
    openssl enc "${aes[@]}" -salt -in "$2" -out "$4.enc" -pass fd:3 3<<<"$pass"
    openssl pkeyutl -encrypt -pubin -inkey "$3" "${oaep[@]}" -in <(printf %s "$pass") | base64 -w0 > "$4.key" ;;
  open)
    pass=$(openssl pkeyutl -decrypt -inkey "$3" "${oaep[@]}" -in <(base64 -d "$2.key"))
    openssl enc -d "${aes[@]}" -in "$2.enc" -out "$4" -pass fd:3 3<<<"$pass" ;;
  lock) openssl enc "${aes[@]}" -salt -in "$2" -out "$4.enc" -pass "file:$3" ;;
  unlock) openssl enc -d "${aes[@]}" -in "$2.enc" -out "$4" -pass "file:$3" ;;
  wait)
    for _ in $(seq 1 240); do  # Up to an hour.
      pull || true
      [ -f "$2.enc" ] && [ -f "$2.key" ] && exit 0
      sleep 15
    done
    exit 1 ;;
  send)
    git add "$2" && git commit -q -m "$3"
    for i in 1 2 3 4 5; do
      pull && git push -q origin "HEAD:$BRANCH" && exit 0
      sleep $((i * 5))
    done
    exit 1 ;;
esac
