import tempfile
import unittest
from pathlib import Path
from xml.etree import ElementTree as ET

from audit import reconcile


class TurnkeyReceiptTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.day = "20261210"
        self.token = "v41-F0401-20261210-example"
        batch = self.root/"SendFile/B2SSTORAGE/BAK"/self.day/("pos_"+self.token+"_7")
        batch.parent.mkdir(parents=True)
        batch.touch()

    def write_receipt(self, name, xml):
        file = self.root/"Unpack/BAK"/name/(self.token+"."+name)
        if name == "SummaryResult":
            file = file.with_name("12345678_PB0_0000000000_0_" + self.day + "_20261211010200000.SummaryResult")
        file.parent.mkdir(parents=True,exist_ok=True)
        file.write_text(xml,encoding="utf-8")

    def status(self):
        return reconcile(self.root,self.day)[0]["status"]

    def test_all_seven_require_both_matching_receipts(self):
        self.assertEqual(self.status(),"待逐批回執")
        proc = ET.Element("ProcessResult")
        ET.SubElement(ET.SubElement(proc,"MessageInfo"),"Id").text=self.token
        info=ET.SubElement(ET.SubElement(proc,"Result"),"Info")
        ET.SubElement(info,"Code").text="00000"
        count=ET.SubElement(info,"Parameter0")
        count.text="1"
        self.write_receipt("ProcessResult",ET.tostring(proc,encoding="unicode"))
        self.assertEqual(self.status(),"逐批回執需核對")
        count.text="7"
        self.write_receipt("ProcessResult",ET.tostring(proc,encoding="unicode"))
        self.assertEqual(self.status(),"待日彙總")
        root=ET.Element("SummaryResult")
        msg=ET.SubElement(ET.SubElement(root,"DetailList"),"Message")
        ET.SubElement(ET.SubElement(msg,"Info"),"Id").text=self.token
        counts=ET.SubElement(msg,"ResultType")
        for tag,n in (("Total",7),("Good",6),("Failed",1)):
            ET.SubElement(ET.SubElement(ET.SubElement(counts,tag),"ResultDetailType"),"Count").text=str(n)
        self.write_receipt("SummaryResult",ET.tostring(root,encoding="unicode"))
        self.assertEqual(self.status(),"日彙總筆數需核對")
        counts.find(".//Good/ResultDetailType/Count").text="7"
        counts.find(".//Failed/ResultDetailType/Count").text="0"
        self.write_receipt("SummaryResult",ET.tostring(root,encoding="unicode"))
        self.assertEqual(self.status(),"待日彙總總數檔")
        final = self.root/"Unpack/BAK/SummaryResult"/("12345678_PB0_0000000000_0_"+self.day+"_20261211010201000-Final.SummaryResult")
        final.write_text("1", encoding="utf-8")
        self.assertEqual(self.status(),"日彙總總數需核對")
        final.write_text("7", encoding="utf-8")
        self.assertEqual(self.status(),"雙回執相符")

    def test_blank_number_report_uses_only_process_receipt(self):
        token = "v41-E0402-20261210-example"
        batch = self.root/"SendFile/B2PMESSAGE/BAK"/self.day/("blank_"+token+"_1")
        batch.parent.mkdir(parents=True)
        batch.touch()
        process = self.root/"Unpack/BAK/ProcessResult"/(token+".ProcessResult")
        process.parent.mkdir(parents=True)
        process.write_text("<Root><MessageInfo><Id>"+token+"</Id></MessageInfo><Result><Info><Code>00000</Code><Parameter0>1</Parameter0></Info></Result></Root>",encoding="utf-8")
        row = next(r for r in reconcile(self.root, self.day) if r["batch"]==token)
        self.assertEqual(row["status"],"逐批回執相符（字軌檔免日彙總）")


if __name__ == "__main__":
    unittest.main()
