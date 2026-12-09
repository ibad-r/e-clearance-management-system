import type { SequentialConfig } from "../../modules/employee/employee.sequential-config";

const areaNames = [
  "HDS Department", "Finance Department", "Fees and Dues Department",
  "Computer Services Department", "Operations Department", "CMS Representative",
  "ORIC", "Store Section", "Warden / Hostel", "Lab In-charge / Office",
  "Information Services Department", "Ward In-charge / Nursing Division",
  "Pharmacy", "Head of Department (HOD)",
];

const areaFailedReasons = [
  "Pending HDS clearance: return Employee ID Card, Health Card, and submit Exit Interview Form.",
  "Pending Finance dues: settle outstanding Loan, Advances, Expense Claims, or Mobile SIM balance.",
  "Pending university fees or departmental dues need to be cleared.",
  "Pending IT assets/access: return Laptop, Desktop, USB, Wi-Fi (Wingle), or deactivate university Email ID.",
  "Pending Operations items: return Fuel Card, Mobile, Visiting Card, Official Stamp, Car Sticker, or Keys.",
  "Pending CMS clearance: complete pending course/grade/attendance records or CMS account handover.",
  "Pending ORIC clearance: settle Research Grants, Advances, or Expense Claims.",
  "Pending Store Section clearance: return store-issued supplies or inventory items.",
  "Pending Hostel clearance: settle hostel accommodation and utility bills.",
  "Pending Lab / Office clearance: return assigned lab equipment, keys, or office assets.",
  "Pending Information Services clearance: return library books or clear information services dues.",
  "Pending Ward / Nursing Division clearance: complete ward handover or return assigned nursing/clinical items.",
  "Pending Pharmacy clearance: settle pharmacy dues or return pharmacy stock/items.",
  "Pending HOD clearance: hand over Official Documents / Records and Department Inventory.",
];

const serial = (number: number) => String(number).padStart(2, "0");
const id = (group: number, number: number) =>
  `d4700000-0000-4000-8000-${String(group * 1000 + number).padStart(12, "0")}`;
const datasetVersion = "fictional-employee-47-v1";
export const employeeDemoMetricKey = "demo_outstanding_items";
const category = {
  id: id(1, 1), code: "DEMO_FC_EMPLOYEE_47", name: "Fictional Faculty of Computing Employees", isActive: true,
};
const template = {
  id: id(2, 1), categoryId: category.id, name: "Fictional 14-Area Employee Clearance", version: 1, isActive: true,
};
const departments = areaNames.map((name, index) => ({
  id: id(3, index + 1), code: `DEMO_FC_AREA_${serial(index + 1)}`, name, isActive: true,
}));
const rules = departments.map((_, index) => ({
  id: id(4, index + 1), code: `DEMO_FC_CLEAR_${serial(index + 1)}`, metricKey: employeeDemoMetricKey,
  operator: "EQ" as const, expectedValue: 0, failMessage: "Fictional outstanding department items.", isActive: true,
}));
const mappings = departments.map((department, index) => ({
  id: id(5, index + 1), templateId: template.id, departmentId: department.id,
  ruleId: rules[index]!.id, stepOrder: index + 1, isRequired: true,
}));
const roster = Array.from({ length: 15 }, (_, index) => {
  const number = index + 1;
  const suffix = serial(number);
  const joinYear = 2019 + (index % 5);
  const joinMonth = String((index % 9) + 1).padStart(2, "0");
  return {
    email: `employee${suffix}@riphah.edu.pk`,
    profile: {
      id: id(6, number), employeeNumber: `DEMO-FC-47-${suffix}`, categoryId: category.id,
      fullName: `Fictional Computing Employee ${suffix}`, designation: "Fictional Lecturer",
      facultyCode: "FC", departmentName: "Fictional Computing Department",
      joiningDate: `${joinYear}-${joinMonth}-01`,
    },
  };
});

const pairs = roster.flatMap(({ profile }, employeeIndex) => departments.map((department, areaIndex) => {
  const base = { employeeId: profile.id, departmentId: department.id };
  if (employeeIndex === 14 && areaIndex === 13) return { ...base, record: null };
  return {
    ...base,
    record: {
      ...base, id: id(7, employeeIndex * departments.length + areaIndex + 1),
      values: { [employeeDemoMetricKey]: employeeIndex === areaIndex || (employeeIndex === 0 && areaIndex === 1) ? 1 : 0 },
    },
  };
}));

export const employeeDemo = { category, template, departments, rules, mappings, roster, pairs };

export function employeeDemoRosterEntry(email: string) {
  return roster.find(entry => entry.email === email);
}

export const employeeDemoSequentialConfig: SequentialConfig = {
  catalogVersion: datasetVersion,
  datasetVersion,
  catalogByCategory: { [category.id]: departments.map(department => department.id) },
  completeDemoEmployeeIds: roster.map(entry => entry.profile.id),
  noRecordDepartmentsByEmployee: Object.fromEntries(roster.map(({ profile }) => [
    profile.id, pairs.filter(pair => pair.employeeId === profile.id && !pair.record).map(pair => pair.departmentId),
  ])),
  visibleReasons: Object.fromEntries(rules.map((rule, index) => [
    rule.id,
    { failed: areaFailedReasons[index]! },
  ])),
};
