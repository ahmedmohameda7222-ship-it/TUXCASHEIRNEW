#!/usr/bin/env python3
"""Anonymous HTTPS download; reject every unapproved redirect and unexpected body."""
import argparse,hashlib,urllib.request,urllib.parse
from pathlib import Path
from release_contract import asset_url,HOSTS,MAX_BYTES,require
class PinnedRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,req,fp,code,msg,headers,newurl):
        check(newurl)
        return super().redirect_request(req,fp,code,msg,headers,newurl)
def check(url):
    u=urllib.parse.urlsplit(url)
    require(u.scheme=="https" and u.hostname in HOSTS.split(",") and u.port in (None,443) and u.username is None and u.password is None and not u.fragment,"unpinned URL")
def main():
    p=argparse.ArgumentParser();p.add_argument("--version-code",required=True);p.add_argument("--sha256",required=True);p.add_argument("--out",type=Path,required=True);a=p.parse_args()
    require(len(a.sha256)==64 and all(c in "0123456789abcdef" for c in a.sha256),"invalid expected digest")
    url=asset_url(a.version_code);check(url)
    opener=urllib.request.build_opener(PinnedRedirect())
    h=hashlib.sha256();n=0
    try:
        with opener.open(url,timeout=30) as r,a.out.open("xb") as f:
            check(r.geturl());require(r.status==200,"unexpected status")
            while chunk:=r.read(65536):
                n+=len(chunk);require(n<=MAX_BYTES,"APK too large");h.update(chunk);f.write(chunk)
        require(n>0 and h.hexdigest()==a.sha256,"public APK hash mismatch")
    except BaseException:a.out.unlink(missing_ok=True);raise
if __name__=="__main__":main()
