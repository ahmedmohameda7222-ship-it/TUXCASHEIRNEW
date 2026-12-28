#!/usr/bin/env python3
"""Strict signed Android release metadata. No publishing or secret generation."""
import argparse, base64, hashlib, pathlib, re, subprocess, tempfile, time
from pathlib import Path
REPO="ahmedmohameda7222-ship-it/TUXCASHEIRNEW"
PACKAGE="com.tux.admin"
ORIGIN="https://tuxcasheirnew-admin.vercel.app"
FEED=f"https://raw.githubusercontent.com/{REPO}/android-updates/stable.manifest"
HOSTS="raw.githubusercontent.com,github.com,release-assets.githubusercontent.com,objects.githubusercontent.com"
MAX_BYTES=150*1024*1024

def require(ok, message):
    if not ok: raise ValueError(message)
def version_code(value):
    s=str(value)
    require(bool(re.fullmatch(r"[1-9][0-9]{0,9}",s)) and 0<int(s)<=2100000000,"invalid Android versionCode")
    return int(s)
def version_name(value):
    require(bool(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:[-.][A-Za-z0-9]+)*",value)) and len(value)<=64,"invalid versionName")
    return value
def asset_name(code): return f"TUX-Admin-android-{version_code(code)}.apk"
def asset_url(code): return f"https://github.com/{REPO}/releases/download/android-{version_code(code)}/{asset_name(code)}"
def require_newer(code,previous): require(version_code(code)>int(previous),"release must monotonically advance versionCode")
def key_der(public):
    try: der=base64.b64decode(public,validate=True)
    except Exception as e: raise ValueError("invalid RSA SPKI public key") from e
    require(base64.b64encode(der).decode()==public,"noncanonical base64 public key")
    result=subprocess.run(["openssl","rsa","-pubin","-inform","DER","-text","-noout"],input=der,stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=True)
    bits=re.search(rb"(?:RSA )?Public-Key: \((\d+) bit",result.stdout)
    require(bits and int(bits.group(1))>=2048,"RSA manifest public key must have at least 2048 bits")
    return der
def validate_config(origin,feed,hosts,public):
    require(origin==ORIGIN and feed==FEED and hosts==HOSTS,"unexpected production origin, manifest URL, or host allowlist")
    key_der(public)
def public_from_private(private):
    return base64.b64encode(subprocess.check_output(["openssl","pkey","-in",str(private),"-pubout","-outform","DER"],stderr=subprocess.PIPE)).decode()
def sign_manifest(apk,code,url,private,valid_days):
    code=version_code(code)
    require(url==asset_url(code),"wrong immutable APK URL")
    require(1<=valid_days<=365,"validity must be 1..365 days")
    size=apk.stat().st_size
    require(0<size<=MAX_BYTES,"invalid APK size")
    with apk.open("rb") as stream: digest=hashlib.file_digest(stream,"sha256").hexdigest()
    expiry=int(time.time())+valid_days*86400
    payload=f"TUX-UPDATE-1\n{PACKAGE}\n{code}\n{url}\n{size}\n{digest}\n{expiry}\n".encode("ascii")
    sig=subprocess.run(["openssl","dgst","-sha256","-sign",str(private)],input=payload,stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=True).stdout
    return base64.b64encode(payload)+b"\n"+base64.b64encode(sig)+b"\n"
def verify_manifest(envelope,public):
    require(0<len(envelope)<=8192,"invalid manifest size")
    lines=envelope.split(b"\n")
    require(len(lines)==3 and not lines[-1],"invalid signed envelope")
    try:
        payload=base64.b64decode(lines[0],validate=True)
        sig=base64.b64decode(lines[1],validate=True)
        fields=payload.decode("ascii").split("\n")
    except Exception as e:raise ValueError("invalid manifest encoding") from e
    der=key_der(public)
    with tempfile.TemporaryDirectory() as tmp:
        path=Path(tmp);(path/"key.der").write_bytes(der);(path/"signature").write_bytes(sig);(path/"payload").write_bytes(payload)
        subprocess.run(["openssl","dgst","-sha256","-verify",str(path/"key.der"),"-keyform","DER","-signature",str(path/"signature"),str(path/"payload")],check=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    require(len(fields)==8 and fields[0]=="TUX-UPDATE-1" and fields[1]==PACKAGE and fields[-1]=="","wrong manifest format or package")
    code=version_code(fields[2]);require(fields[3]==asset_url(code),"wrong immutable URL")
    require(bool(re.fullmatch("[1-9][0-9]{0,9}",fields[4])) and 0<int(fields[4])<=MAX_BYTES,"invalid size")
    require(bool(re.fullmatch("[a-f0-9]{64}",fields[5])),"invalid digest")
    require(bool(re.fullmatch("[1-9][0-9]{0,18}",fields[6])),"invalid expiry")
    return {"versionCode":code,"url":fields[3],"size":int(fields[4]),"sha256":fields[5],"expires":int(fields[6])}
def validate_apk_info(badging,certificate,code,name,expected):
    require(bool(re.fullmatch("[a-f0-9]{64}",expected)),"expected APK signer digest missing")
    m=re.search(r"^package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'",badging,re.M)
    require(m and m.groups()==(PACKAGE,str(version_code(code)),version_name(name)),"APK identity/version mismatch")
    require("application-debuggable" not in badging,"production APK is debuggable")
    digests=re.findall(r"^Signer #[0-9]+ certificate SHA-256 digest: ([a-fA-F0-9]{64})\s*$",certificate,re.M)
    require(len(digests)==1 and digests[0].lower()==expected,"APK signing certificate mismatch")
def inspect_apk(apk,sdk,code,name,expected):
    build=Path(sdk)/"build-tools"/"35.0.0"
    badging=subprocess.check_output([str(build/"aapt2"),"dump","badging",str(apk)],text=True)
    cert=subprocess.check_output([str(build/"apksigner"),"verify","--min-sdk-version","26","--print-certs",str(apk)],text=True)
    validate_apk_info(badging,cert,code,name,expected)
if __name__=="__main__":
    import os
    parser=argparse.ArgumentParser()
    parser.add_argument("command",choices=["config","apk","sign","baseline"])
    parser.add_argument("--version-code");parser.add_argument("--version-name");parser.add_argument("--apk",type=Path);parser.add_argument("--key",type=Path);parser.add_argument("--out",type=Path);parser.add_argument("--manifest",type=Path)
    args=parser.parse_args()
    public=os.environ["TUX_ANDROID_UPDATE_PUBLIC_KEY"]
    if args.command=="config":
        validate_config(ORIGIN,FEED,HOSTS,public)
        version_code(args.version_code);version_name(args.version_name)
    elif args.command=="apk":
        inspect_apk(args.apk,os.environ["ANDROID_HOME"],args.version_code,args.version_name,os.environ["TUX_ANDROID_CERT_SHA256"])
    elif args.command=="sign":
        require(public_from_private(args.key)==public,"manifest signer does not match pinned public key")
        signed=sign_manifest(args.apk,args.version_code,asset_url(args.version_code),args.key,365)
        verify_manifest(signed,public);args.out.write_bytes(signed)
    else:
        info=verify_manifest(args.manifest.read_bytes(),public)
        require_newer(args.version_code,info["versionCode"])
        print(info["versionCode"])
