"""Checks every saved answer against the schema inside Sonos's WSDL: validate.py <wsdl>"""
import sys, glob
from lxml import etree
X = "{http://www.w3.org/2001/XMLSchema}"
wsdl = etree.parse(sys.argv[1]).getroot()
schema_el = next(wsdl.iter(X + "schema"))
schema = etree.XMLSchema(etree.fromstring(etree.tostring(schema_el)))
bad = 0
for f in sorted(glob.glob("out/*.xml")):
    body = etree.parse(f).getroot()[0][0]
    if not schema.validate(etree.fromstring(etree.tostring(body))):
        bad += 1; print(f, schema.error_log.last_error)
print("invalid:", bad, "of", len(glob.glob("out/*.xml"))); sys.exit(bool(bad))
