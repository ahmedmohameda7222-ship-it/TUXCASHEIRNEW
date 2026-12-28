import base64, pathlib, subprocess, tempfile, time, unittest
import release_contract as rc

class ReleaseContractTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.root=pathlib.Path(self.temp.name)
        self.key=self.root/"private.pem"
        subprocess.run(["openssl","genpkey","-algorithm","RSA","-pkeyopt","rsa_keygen_bits:2048","-out",str(self.key)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        self.public=base64.b64encode(subprocess.check_output(["openssl","pkey","-in",str(self.key),"-pubout","-outform","DER"])).decode()
        self.apk=self.root/"test.apk";self.apk.write_bytes(b"fixture-apk")
    def tearDown(self): self.temp.cleanup()
    def test_exact_identity_and_https_config(self):
        rc.validate_config(rc.ORIGIN,rc.FEED,rc.HOSTS,self.public)
        for origin,feed,hosts,key in [(rc.ORIGIN+"/",rc.FEED,rc.HOSTS,self.public),("https://evil.invalid",rc.FEED,rc.HOSTS,self.public),(rc.ORIGIN,"https://raw.githubusercontent.com/evil/stable",rc.HOSTS,self.public),(rc.ORIGIN,rc.FEED,rc.HOSTS+",evil.invalid",self.public),(rc.ORIGIN,rc.FEED,rc.HOSTS,"bogus")]:
            with self.assertRaises((ValueError,subprocess.CalledProcessError)):rc.validate_config(origin,feed,hosts,key)
    def test_signed_metadata_matches_immutable_asset_and_rejects_tampering(self):
        url=rc.asset_url(113)
        signed=rc.sign_manifest(self.apk,113,url,self.key,180)
        fields=rc.verify_manifest(signed,self.public)
        self.assertEqual(fields["versionCode"],113)
        self.assertEqual(fields["url"],url)
        self.assertEqual(fields["size"],11)
        with self.assertRaises((ValueError,subprocess.CalledProcessError)):rc.verify_manifest(signed.replace(b"A",b"B",1),self.public)
        with self.assertRaises(ValueError):rc.sign_manifest(self.apk,113,"https://github.com/other/releases/download/android-113/evil.apk",self.key,180)
    def test_monotonic_and_strict_versions(self):
        self.assertEqual(rc.version_code("113"),113)
        for code in ["0","-1","1.5","01","2100000001","1;echo"]:
            with self.assertRaises(ValueError):rc.version_code(code)
        rc.require_newer(113,112)
        for code in (112,111):
            with self.assertRaises(ValueError):rc.require_newer(code,112)
    def test_exact_apk_metadata_and_cert(self):
        line="package: name='com.tux.admin' versionCode='113' versionName='0.1.13'"
        printcert="Signer #1 certificate SHA-256 digest: "+ "a"*64
        rc.validate_apk_info(line,printcert,113,"0.1.13","a"*64)
        for info,cert in [(line.replace("com.tux.admin","com.tux.admin.updateqa"),printcert),(line.replace("113","112"),printcert),(line+"\napplication-debuggable",printcert),(line,printcert.replace("a"*64,"b"*64)),(line,printcert+"\nSigner #2 certificate SHA-256 digest: "+"c"*64)]:
            with self.assertRaises(ValueError):rc.validate_apk_info(info,cert,113,"0.1.13","a"*64)
if __name__=="__main__":unittest.main()
