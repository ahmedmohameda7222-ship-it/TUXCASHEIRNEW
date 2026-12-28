#!/usr/bin/env python3
"""Offline production metadata helper. No publishing or secret generation."""
import argparse
from pathlib import Path
from release_contract import sign_manifest,verify_manifest,public_from_private
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--apk",type=Path,required=True)
    parser.add_argument("--url",required=True)
    parser.add_argument("--version-code",type=int,required=True)
    parser.add_argument("--private-key",type=Path,required=True)
    parser.add_argument("--out",type=Path,required=True)
    parser.add_argument("--valid-days",type=int,default=365)
    args=parser.parse_args()
    envelope=sign_manifest(args.apk,args.version_code,args.url,args.private_key,args.valid_days)
    info=verify_manifest(envelope,public_from_private(args.private_key))
    args.out.write_bytes(envelope)
    print(f"Signed update metadata: versionCode={info['versionCode']}, bytes={info['size']}, sha256={info['sha256']}")
if __name__=="__main__":main()
