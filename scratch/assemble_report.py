# scratch/assemble_report.py
import os
import re
from sections_part1 import PART1
from sections_part2 import PART2
from sections_part3 import PART3
from sections_part4 import PART4
from sections_part5 import PART5

output_path = r"C:\Users\sasidhar\.gemini\antigravity\brain\d101babb-2047-487d-a04e-7a3719f9b254\POSTGRESQL_SCHEMA_DESIGN_REPORT.md"

full_report = "\n\n".join([PART1, PART2, PART3, PART4, PART5])

# Validate sections 1 to 17
sections = [
    "1. EXECUTIVE SUMMARY",
    "2. ALL PREVIOUS FINDINGS AND THEIR RESOLUTIONS",
    "3. COMPLETE 53-TABLE INVENTORY",
    "4. FULL DDL FOR ALL 53 TABLES",
    "5. COMPLETE RELATIONSHIP AND FOREIGN-KEY DEFINITIONS",
    "6. COMPLETE ROW-LEVEL SECURITY (RLS) POLICIES",
    "7. CROSS-GYM RELATIONAL INTEGRITY DESIGN",
    "8. PAYMENT AND WEBHOOK LIFECYCLE",
    "9. GUEST BOOKING DESIGN",
    "10. ORPHAN IDENTITY MIGRATION STRATEGY",
    "11. COMPLETE MERMAID ER DIAGRAM",
    "12. MAPPING OF ALL 48 JSON ENTITIES TO 53 POSTGRESQL TABLES",
    "13. INDEX AND PERFORMANCE STRATEGY",
    "14. MIGRATION SEQUENCE (9 PHASES)",
    "15. DATA PRESERVATION AND ROLLBACK STRATEGY",
    "16. REMAINING LIMITATIONS AND RISKS",
    "17. FINAL CORRECTION CHECKLIST"
]

print("Validating sections:")
for s in sections:
    if s in full_report:
        print(f"  [PASS] Found: {s}")
    else:
        print(f"  [FAIL] Missing: {s}")

# Validate CREATE TABLE statements
tables = re.findall(r"CREATE TABLE (?:IF NOT EXISTS )?([a-z_]+)", full_report)
unique_tables = sorted(list(set(tables)))
print(f"\nTotal CREATE TABLE statements: {len(tables)}")
print(f"Unique tables defined: {len(unique_tables)}")

# Verify 53 tables
if len(unique_tables) == 53:
    print("  [PASS] Exactly 53 unique tables defined in DDL!")
else:
    print(f"  [WARN] Table count is {len(unique_tables)}, expected 53!")

# Write file
with open(output_path, "w", encoding="utf-8") as f:
    f.write(full_report)

file_size = os.path.getsize(output_path)
print(f"\nSuccessfully written to {output_path}")
print(f"Total file size: {file_size:,} bytes")
