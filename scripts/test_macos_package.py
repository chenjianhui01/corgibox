import json
import subprocess
import unittest
from xml.etree import ElementTree as ET

from package_macos import MINIMUM, TRIPLES, distribution


class InstallerTests(unittest.TestCase):
    def test_preflight(self):
        # 对最终 XML 中的表达式执行测试，避免测试与安装器分别维护判断逻辑。
        for arch in TRIPLES:
            xml = ET.fromstring(distribution(arch))
            self.assertEqual(xml.find("volume-check/allowed-os-versions/os-version").get("min"), "14.0")
            self.assertEqual(xml.find("options").get("hostArchitectures"), "arm64,x86_64")
            source = xml.findtext("script")
            check = xml.find("installation-check").get("script")
            self.assertEqual(check, f"checkCompatibility('{MINIMUM}', '{arch}')")
            program = source + """
                function test(version, machine, optional) {
                    globalThis.my = {result:{}};
                    globalThis.system = {
                        version:{ProductVersion:version},
                        compareVersions:(a,b)=>Math.sign(parseFloat(a)-parseFloat(b)),
                        sysctl:key=>{
                            if (key==='hw.machine') return machine;
                            if (optional===null) throw Error('not present');
                            return optional;
                        }
                    };
                    const ok = """ + check + """;
                    return ok ? 'ok' : my.result.type + ' ' + my.result.message;
                }
                console.log(JSON.stringify([
                    test('14.0','arm64',1), test('14.7','x86_64',null),
                    test('15.7','x86_64','1'),test('13.6','arm64',1),
                    test('12.0','x86_64',0),test('26.0','x86_64',0),test('15.0','unknown',null)
                ]));
            """
            results = json.loads(subprocess.check_output(["node", "-e", program]))
            for n, host in [(0, "arm64"), (1, "x86_64"), (2, "arm64"), (5, "x86_64")]:
                if host == arch:
                    self.assertEqual(results[n], "ok")
                else:
                    self.assertTrue(results[n].startswith("Fatal "))
                    self.assertIn(host, results[n])
            for n in (3, 4):
                self.assertIn("需要 macOS 14.0", results[n])
            self.assertIn("无法确定", results[6])
