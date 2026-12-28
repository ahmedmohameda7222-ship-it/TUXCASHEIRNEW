#!/usr/bin/env python3
"""Real Android PackageInstaller upgrade using only the disposable updateqa package."""
import os,re,subprocess,time,xml.etree.ElementTree as ET
from pathlib import Path
PACKAGE="com.tux.admin.updateqa"
RUNNER="com.tux.admin.updateqa.test/androidx.test.runner.AndroidJUnitRunner"
tmp=Path(os.environ["RUNNER_TEMP"])/"tux-android-updateqa"
evidence=Path("native-update-evidence");evidence.mkdir(exist_ok=True)
ADB=[str(Path(os.environ["ANDROID_HOME"])/"platform-tools/adb"),"-s","emulator-5554"]
def command(*args,timeout=30,check=True):
    return subprocess.run([*ADB,*args],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=timeout,check=check)
def out(*args,**kw):return command(*args,**kw).stdout.decode(errors="replace")
def ensure(ok,message):
    if not ok:raise RuntimeError(message)
def screen(name):
    b=command("exec-out","screencap","-p").stdout
    ensure(b[:8]==b"\x89PNG\r\n\x1a\n" and b[-12:]==bytes.fromhex("0000000049454e44ae426082"),"incomplete actual screenshot")
    (evidence/(name+".png")).write_bytes(b)
def tree():
    command("shell","uiautomator","dump","/sdcard/tux-updateqa.xml",timeout=10)
    data=command("exec-out","cat","/sdcard/tux-updateqa.xml",timeout=10).stdout
    return ET.fromstring(data)
def wait_ui(predicate,name,seconds=75):
    deadline=time.monotonic()+seconds
    last=None
    while time.monotonic()<deadline:
        try:
            last=tree();r=predicate(list(last.iter("node")))
            if r is not None:
                (evidence/(name+".xml")).write_bytes(ET.tostring(last));screen(name)
                return r
        except (ET.ParseError,subprocess.SubprocessError):pass
        time.sleep(1)
    if last is not None:(evidence/(name+"-failure.xml")).write_bytes(ET.tostring(last))
    screen(name+"-failure")
    raise RuntimeError("UI condition timed out: "+name)
def text_node(nodes,text,packages):
    return next((n for n in nodes if n.get("text")==text and n.get("package") in packages and n.get("enabled")=="true"),None)
def tap(node):
    bounds=re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]",node.get("bounds",""))
    ensure(bounds is not None,"missing real screen bounds")
    x1,y1,x2,y2=map(int,bounds.groups());ensure(x2>x1 and y2>y1,"invalid real bounds")
    command("shell","input","tap",str((x1+x2)//2),str((y1+y2)//2))
def instrument(method):
    result=out("shell","am","instrument","-w","-r","-e","class","com.tux.admin.update.UpdatePersistenceTest#"+method,RUNNER,timeout=90)
    (evidence/(method+".txt")).write_text(result)
    ensure(re.search(r"^OK \(1 test\)$",result,re.M) and "FAILURES!!!" not in result,method+" failed")
def package_info(expected):
    p=out("shell","dumpsys","package",PACKAGE)
    # API 35 dumpsys no longer exposes the legacy userId field consistently.
    # Record the full diagnostics first, then ask PackageManager for the actual UID of user 0.
    (evidence/f"package-{expected}.txt").write_text(p)
    ensure(re.search(r"\bversionCode="+str(expected)+r"\b",p),"wrong installed version")
    listing=out("shell","pm","list","packages","-U","--user","0",PACKAGE)
    (evidence/f"package-uid-{expected}.txt").write_text(listing)
    matches=[m.group(1) for line in listing.splitlines() if (m:=re.fullmatch(r"package:"+re.escape(PACKAGE)+r"\s+uid:(\d+)",line.strip()))]
    ensure(len(matches)==1 and int(matches[0])>=10000,"missing or ambiguous exact package UID")
    # Independent Linux process identity from the disposable debuggable package.
    run_uid=out("shell","run-as",PACKAGE,"id","-u").strip()
    (evidence/f"run-as-uid-{expected}.txt").write_text(run_uid+"\n")
    ensure(run_uid==matches[0],"PackageManager UID disagrees with actual sandbox UID")
    return matches[0]
def main():
    # The only adb installs are the OLD package and its test APK. The new APK MUST
    # be obtained by the real app updater and committed after visible OS confirmation.
    command("install","-t",str(tmp/"old.apk"),timeout=90)
    command("install","-t",str(tmp/"test.apk"),timeout=90)
    old_uid=package_info(112)
    instrument("seedQaState")
    command("shell","am","start","-n",PACKAGE+"/com.tux.admin.MainActivity")
    install=wait_ui(lambda nodes:text_node(nodes,"Install update",{PACKAGE}),"01-real-updater-ready")
    tap(install)
    # A fresh Android device requires explicit per-app installation permission.
    # Exercise actual Settings rather than race an adb appops override.
    settings=wait_ui(lambda nodes:text_node(nodes,"Open Android settings",{PACKAGE}),"01a-permission-required")
    tap(settings)
    settings_packages={"com.android.settings","com.google.android.settings"}
    def permission_switch(nodes, checked=None):
        visible=[n for n in nodes if n.get("package") in settings_packages]
        # Verify the intended app's unknown-source permission screen before tapping.
        if not any("TUX Admin Update QA" in (n.get("text") or "") for n in visible):return None
        if not any("Allow from this source" in (n.get("text") or "") for n in visible):return None
        return next((n for n in visible if n.get("checkable")=="true" and n.get("enabled")=="true" and (checked is None or n.get("checked")==checked)),None)
    switch=wait_ui(permission_switch,"01b-actual-android-settings")
    if switch.get("checked")!="true":tap(switch)
    wait_ui(lambda nodes:permission_switch(nodes,"true"),"01c-install-source-allowed")
    command("shell","input","keyevent","KEYCODE_BACK")
    install=wait_ui(lambda nodes:text_node(nodes,"Install update",{PACKAGE}),"01d-updater-ready-after-settings")
    tap(install)
    installer_packages={"com.google.android.packageinstaller","com.android.packageinstaller","com.android.permissioncontroller","com.google.android.permissioncontroller"}
    def confirm(nodes):
        ensure(not any(n.get("package")=="com.tux.admin" for n in nodes),"production package in test UI")
        label=any("TUX Admin Update QA" in (n.get("text") or "") for n in nodes)
        if not label:return None
        update=text_node(nodes,"Update",installer_packages)
        return update if update is not None else text_node(nodes,"Install",installer_packages)
    button=wait_ui(confirm,"02-real-android-confirmation")
    tap(button)
    deadline=time.monotonic()+90
    while time.monotonic()<deadline:
        raw=out("shell","dumpsys","package",PACKAGE)
        if re.search(r"\bversionCode=113\b",raw):break
        time.sleep(1)
    ensure(package_info(113)==old_uid,"package UID changed during update")
    instrument("verifyQaState")
    command("shell","am","start","-n",PACKAGE+"/com.tux.admin.MainActivity")
    wait_ui(lambda nodes:text_node(nodes,"Sign in",{PACKAGE}),"03-updated-native-pin")
    (evidence/"result.txt").write_text("PASS: real signed 112→113 HTTPS update, actual OS permission and confirmation, same UID, encrypted Keystore token, retained command and private file; PIN screen after current-version check. No production service used.\n")
if __name__=="__main__":main()
