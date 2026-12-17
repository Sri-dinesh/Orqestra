/**
 * Generates the FILLED institution-wide demo workbook for Vardhaman College
 * of Engineering (B.Tech, years 1-4).
 *   npm run template:demo
 * Output: public/templates/orqestra-allotment-demo.xlsx
 *
 * Structure (per user specification):
 *   Branches : CSE (9 sections/year), CSD (3), CSM (1*, reads "csm-sec"),
 *              MEC (2), CIVIL (1*, reads "civil-sec"), EEE (2), ECE (3)
 *              - "1" for CSM/CIVIL is the literal instruction ("csm-sec",
 *                "civil-sec"). Change `sectionsPerYear` below to widen.
 *              CSE-9 sections are named CSE-A1..CSE-I4 (year suffix keeps
 *              names unique within the department - feasibility requires it).
 *   Years    : 1, 2, 3, 4 (semester = 2*year - 1, ODD term 2026-27)
 *   Subjects : 12 per branch-semester = 6 theory + 3 labs + 3 elective options.
 *   Faculty  : ~300 (branch teaching pools + 3 elective-only/year
 *              + 1 advisor spare/branch + 2 institution leaders).
 *              All pool faculty are ASSISTANT_PROFESSOR (see addFaculty:
 *              PROFESSOR/HOD/PRINCIPAL roles derive blockFirstPeriod at
 *              import, which makes any P1 session - including CDC - a
 *              FIRST_PERIOD_BAN_VIOLATION).
 *   Rooms    : 84 homerooms + 28 labs + 84 elective halls = 196 rooms.
 *
 * Week budget (6 days x 7 periods = 42): elective basket blocks the last
 * 3 slots daily (18 slots). Six theory subjects x 3 sessions = 18 periods
 * and three 2-period labs = 6 core periods. Together with the 18 basket
 * periods, each section has 42 periods of scheduled demand.
 *
 * Faculty allotment: a branch pool rotates over ALL core subjects, but
 * assignment is GREEDY least-loaded (ties rotate). Every branch has ten
 * core faculty per section/year, keeping assigned loads within cadence
 * capacity. Weekly maximum is 24; minimums remain blank to avoid artificial
 * underload constraints in a generated demonstration dataset.
 *
 * Labs are PARALLEL (2 batches, one 2-period block counted once for load)
 * and need a lab room per session: lab sessions/week per branch =
 * sections x 3. Lab rooms account for two non-overlapping 2-period blocks
 * per day in the four core periods.
 *
 * Elective basket: FOUR groups per branch, one PER YEAR (BASKET-<BR>-
 * Y1..Y4), each with 3 options, 3 distinct halls + 3 distinct elective-only
 * faculty. Per-year groups are load-bearing: placeElectives() blocks EVERY
 * eligible section at the basket slots, so one shared all-years group
 * strangles a 36-section branch into 4 teaching slots/day (279k search
 * nodes / 30s timeout in probe-cse.ts). With per-year groups each solve
 * blocks only that year's sections, and distinct faculty/rooms per group
 * mean no same-slot collisions across years. Capacity 70 >= strength 60.
 * Option subject codes are workbook-unique per year (<BR>-EL<k>-Y<year>).
 *
 * IMPORT CONTRACT NOTE: eligible-section names here are BARE section
 * names (e.g. CSE-A2) spanning 4 years; plan-import resolves each name
 * within the representative branch against parsed.sections to recover
 * its own year (multi-year baskets). If a future edit makes eligible
 * names ambiguous across branches, widen the sheet to full
 * BRANCH|YEAR|NAME triples instead.
 */
import * as XLSX from 'xlsx';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const TEMPLATE_VERSION = '1.0.0';
const OUTPUT = 'public/templates/orqestra-allotment-demo.xlsx';

// ------------------------------------------------------------------ config

const INSTITUTION = 'Vardhaman College of Engineering';
const TERM = '2026-27 ODD';
const DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const PERIODS_PER_DAY = 7;
const STRENGTH = 60;
const AFFIX = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'];

// Cadence plus the elective basket limits core faculty to two periods/day
// in the first four slots. Ten faculty per section/year keeps each teacher
// within cadence capacity while leaving realistic workload headroom.
const BRANCHES = [
  { code: 'CSE', name: 'Computer Science and Engineering', sectionsPerYear: 9, pool: 90, roomBlock: 101 },
  { code: 'CSD', name: 'Computer Science and Design', sectionsPerYear: 3, pool: 30, roomBlock: 201 },
  { code: 'CSM', name: 'Computer Science and Engineering (AI & ML)', sectionsPerYear: 1, pool: 10, roomBlock: 301 },
  { code: 'MEC', name: 'Mechanical Engineering', sectionsPerYear: 2, pool: 20, roomBlock: 401 },
  { code: 'CIVIL', name: 'Civil Engineering', sectionsPerYear: 1, pool: 10, roomBlock: 501 },
  { code: 'EEE', name: 'Electrical and Electronics Engineering', sectionsPerYear: 2, pool: 20, roomBlock: 601 },
  { code: 'ECE', name: 'Electronics and Communication Engineering', sectionsPerYear: 3, pool: 30, roomBlock: 701 },
];
// Per branch per year: 3 elective-only faculty (one per option). 12/branch
// total - distinct across years so parallel baskets never collide on the
// same faculty at the same slot.
const ELECTIVE_FACULTY_PER_BRANCH = 3;

// ------------------------------------------------------------ subject plans

const CORE_CURRICULA = {
  CSE: [
    ['Digital Logic Design', 'Data Structures', 'Object-Oriented Programming'],
    ['Computer Organization', 'Database Management Systems', 'Operating Systems'],
    ['Design and Analysis of Algorithms', 'Computer Networks', 'Software Engineering'],
    ['Machine Learning', 'Cloud Computing', 'Distributed Systems'],
  ],
  CSD: [
    ['Design Foundations', 'Programming for Interaction', 'Visual Communication'],
    ['Human-Computer Interaction', 'Interaction Design', 'Digital Product Design'],
    ['Service Design', 'Inclusive Design', 'Design Research Methods'],
    ['Experience Strategy', 'Design Systems', 'Emerging Interfaces'],
  ],
  CSM: [
    ['Python Programming', 'Data Structures', 'Introduction to Artificial Intelligence'],
    ['Statistical Learning', 'Database Systems', 'Machine Learning'],
    ['Deep Learning', 'Natural Language Processing', 'Computer Vision'],
    ['Generative AI', 'MLOps', 'Responsible AI Systems'],
  ],
  MEC: [
    ['Engineering Mechanics', 'Materials Science', 'Thermodynamics'],
    ['Fluid Mechanics', 'Manufacturing Processes', 'Machine Design'],
    ['Heat Transfer', 'Dynamics of Machinery', 'CAD/CAM'],
    ['Finite Element Methods', 'Automotive Engineering', 'Renewable Energy Systems'],
  ],
  CIVIL: [
    ['Surveying', 'Building Materials', 'Engineering Mechanics'],
    ['Structural Analysis', 'Geotechnical Engineering', 'Fluid Mechanics'],
    ['Reinforced Concrete Design', 'Transportation Engineering', 'Environmental Engineering'],
    ['Earthquake Engineering', 'Construction Project Management', 'Sustainable Infrastructure'],
  ],
  EEE: [
    ['Circuit Theory', 'Electrical Machines', 'Electromagnetic Fields'],
    ['Power Systems', 'Control Systems', 'Power Electronics'],
    ['Electrical Drives', 'Digital Signal Processing', 'Power System Protection'],
    ['Smart Grids', 'Electric Vehicle Systems', 'Renewable Power Integration'],
  ],
  ECE: [
    ['Electronic Devices', 'Network Analysis', 'Digital Logic Design'],
    ['Analog Circuits', 'Signals and Systems', 'Microprocessors'],
    ['Digital Communication', 'VLSI Design', 'Embedded Systems'],
    ['Wireless Networks', 'Antenna Engineering', 'Internet of Things'],
  ],
};

const LAB_CURRICULA = {
  CSE: ['Programming', 'Database Systems', 'Networks and Systems'],
  CSD: ['Design Studio', 'Prototyping', 'User Research'],
  CSM: ['Python and Data Analysis', 'Machine Learning', 'Deep Learning'],
  MEC: ['Workshop Practice', 'Manufacturing', 'Thermal Engineering'],
  CIVIL: ['Surveying', 'Materials Testing', 'Geotechnical Engineering'],
  EEE: ['Electrical Circuits', 'Machines', 'Power Electronics'],
  ECE: ['Electronics', 'Communication Systems', 'Embedded Systems'],
};

function branchSubjects(branch, year) {
  const sem = 2 * year - 1;
  const core = CORE_CURRICULA[branch][year - 1];
  const labTitles = LAB_CURRICULA[branch];
  const theory = [
    [`${branch}-T1-Y${year}`, 'Engineering Mathematics', 3],
    [`${branch}-T2-Y${year}`, core[0], 3],
    [`${branch}-T3-Y${year}`, core[1], 3],
    [`${branch}-T4-Y${year}`, core[2], 3],
    [`${branch}-T5-Y${year}`, 'Professional Communication', 3],
    [`${branch}-CDC-Y${year}`, 'Competitive Programming & Aptitude (CDC)', 3],
  ];
  const labs = [
    [`${branch}-L1-Y${year}`, `${branch} ${labTitles[0]} Laboratory`],
    [`${branch}-L2-Y${year}`, `${branch} ${labTitles[1]} Laboratory`],
    [`${branch}-L3-Y${year}`, `${branch} ${labTitles[2]} Laboratory`],
  ];
  return { theory, labs, sem };
}

const electiveSubjectsOf = (branch, year) => [
  [`${branch}-EL1-Y${year}`, 'Cloud Computing & Virtualization'],
  [`${branch}-EL2-Y${year}`, 'Data Science Fundamentals'],
  [`${branch}-EL3-Y${year}`, 'Cyber Security Essentials'],
];
const electiveGroupOf = (branch, year) => `BASKET-${branch}-Y${year}`;

// --------------------------------------------------------------- name pools

const FIRST_IN = ['Aarav','Aditi','Akash','Ananya','Anil','Arjun','Ashwini','Divya','Gowtham','Harika','Kavya','Kiran','Lakshmi','Manoj','Meera','Naveen','Neha','Nikhil','Pavani','Poojitha','Pranay','Priya','Rahul','Ramesh','Rani','Ravi','Rekha','Rohith','Sandhya','Sangeetha','Sathish','Shravani','Sneha','Sravani','Srinivas','Supriya','Tejaswi','Varun','Venkatesh','Vidya','Vinay','Vishnu','Yashwanth'];
const LAST_IN = ['Reddy','Kumar','Sharma','Patel','Naidu','Rao','Varma','Chowdary','Iyer','Gupta','Singh','Khan','Das','Bose','Menon','Pillai','Nair','Kurup','Shetty','Hegde','Rajan','Murthy','Swamy','Acharya','Bhatt','Desai','Joshi','Kulkarni','Parmar','Trivedi','Agarwal','Mishra','Pandey','Tiwari','Yadav','Chandra','Babu','Latha','Kumari','Devi'];
const TITLES = ['Dr.', 'Dr.', 'Dr.', 'Prof.', 'Ms.', 'Mr.'];
let nameSeed = 0;
function makeName() {
  const n = nameSeed++;
  const first = FIRST_IN[n % FIRST_IN.length];
  const last = LAST_IN[Math.floor(n / FIRST_IN.length) % LAST_IN.length];
  return `${TITLES[n % TITLES.length]} ${first} ${last}`;
}

// ------------------------------------------------------------------ faculty

const facultyRows = [];
const branchPool = new Map(); // branch -> teaching codes[]
const branchElective = new Map(); // "BRANCH|year" -> elective-only codes[3]

function addFaculty(code, name, role, branches, years, staffKind) {
  // Leave minimum load unset: faculty teaching loads vary by branch and role,
  // and a hard minimum can make otherwise feasible demo workloads impossible.
  facultyRows.push([code, name, role, branches, years.join(';'), staffKind, '', 24, '', '']);
}

for (const b of BRANCHES) {
  const codes = [];
  for (let k = 0; k < b.pool; k++) {
    const code = `${b.code}F${String(k + 1).padStart(2, '0')}`;
    codes.push(code);
    // ALL pool faculty are ASSISTANT_PROFESSOR: the importer derives
    // blockFirstPeriod for HOD/PRINCIPAL/PROFESSOR roles (plan-import),
    // and a P1 CDC fixed class taught by such a faculty is an immediate
    // FIRST_PERIOD_BAN_VIOLATION. Seniority in this demo is carried by
    // the F99 advisor spares + VCE01/VCE02 leaders, who teach nothing.
    const role = 'ASSISTANT_PROFESSOR';
    addFaculty(code, makeName(), role, b.code, [1, 2, 3, 4], 'TEACHING');
  }
  // Advisor spare: teaches nothing, so the P1 CDC fixed class can never
  // trip the H21 first-period ban for the sections it advises. (Reviewers
  // may instead reassign advisors to pool members outside the CDC pool;
  // the spare keeps every branch-year safe by construction.)
  addFaculty(`${b.code}F99`, makeName(), 'ASSOCIATE_PROFESSOR', b.code, [1, 2, 3, 4], 'TEACHING'); // advisor spare: never allotted, so its H21 advisor ban never binds
  branchPool.set(b.code, codes);

  for (let year = 1; year <= 4; year++) {
    const ecodes = [];
    for (let k = 0; k < 3; k++) {
      const code = `${b.code}E${year}${k + 1}`;
      ecodes.push(code);
      addFaculty(code, makeName(), 'ASSISTANT_PROFESSOR', b.code, [year], 'TEACHING');
    }
    branchElective.set(`${b.code}|${year}`, ecodes);
  }
}
// Institution leaders (no load; underload is not an ERROR without rankBands).
facultyRows.push(['VCE01', 'Dr. K. S. Rao', 'PRINCIPAL', BRANCHES.map((b) => b.code).join(';'), '1;2;3;4', 'TEACHING', 8, 24, '', '']);
facultyRows.push(['VCE02', 'Dr. A. Prasad', 'HOD', 'CSE', '1;2;3;4', 'TEACHING', 8, 24, '', '']);

// ---------------------------------------------------------------- sections

const sectionRows = [];
const roomRows = [];
const sectionsByBranchYear = new Map();
const homeroomOf = new Map();

const labRoomsFor = (sectionsPerYear) => {
  // Sessions/week = sections x 3. A two-period lab fits twice daily in
  // the four core periods, split by the break after period 2.
  const sessions = sectionsPerYear * 4 * 3;
  return Math.ceil(sessions / (6 * 2)) + 1;
};

for (const b of BRANCHES) {
  for (let year = 1; year <= 4; year++) {
    const sem = 2 * year - 1;
    const names = [];
    for (let i = 0; i < b.sectionsPerYear; i++) {
      // Section names must be unique within a department (feasibility
      // DUPLICATE_SECTION_NAME): suffix the year digit, e.g. CSE-A1..A4.
      const name = `${b.code}-${AFFIX[i]}${year}`;
      const roomNo = String(b.roomBlock * 10 + year * 10 + i);
      names.push(name);
      homeroomOf.set(name, roomNo);
      sectionRows.push([
        b.code, year, sem, name, STRENGTH, roomNo, `${b.code}F99`,
        `A1:${STRENGTH / 2};A2:${STRENGTH / 2}`,
        year === 4 ? 'Y' : 'N',
      ]);
      roomRows.push([roomNo, `${b.code} Theory Room ${roomNo} (Y${year})`, 'THEORY', 70, b.code]);
    }
    sectionsByBranchYear.set(`${b.code}|${year}`, names);
  }
  const labs = labRoomsFor(b.sectionsPerYear);
  for (let k = 0; k < labs; k++) {
    roomRows.push([`${b.roomBlock}5${k}`, `${b.code} Laboratory ${k + 1}`, 'LAB', 65, b.code]);
  }
  // 12 seminar halls/branch: 3 options x 4 years, distinct per year-group
  // so parallel per-year baskets never share a hall at the same slot.
  for (let year = 1; year <= 4; year++) {
    for (let k = 0; k < 3; k++) {
      roomRows.push([`${b.roomBlock}6${year}${k}`, `${b.code} Seminar Hall Y${year}-${k + 1}`, 'GENERAL', 70, b.code]);
    }
  }
}

// ---------------------------------------------------------------- subjects

const subjectRows = [];
for (const b of BRANCHES) {
  for (let year = 1; year <= 4; year++) {
    const { theory, labs } = branchSubjects(b.code, year);
    const ccBase = `A5${year}`;
    theory.forEach(([code, title, hrs], i) => {
      subjectRows.push([b.code, code, title, `${ccBase}1${i}`, 'THEORY', hrs, 1, '', '', '']);
    });
    labs.forEach(([code, title], i) => {
      subjectRows.push([b.code, code, title, `${ccBase}2${i}`, 'LAB', 1, 2, 'PARALLEL', 2, '']);
    });
    electiveSubjectsOf(b.code, year).forEach(([code, title], i) => {
      subjectRows.push([b.code, code, title, `A59${year}${i}`, 'ELECTIVE', 1, 1, '', '', electiveGroupOf(b.code, year)]);
    });
  }
}

// --------------------------------------------------------------- allotment
// Greedy least-loaded assignment over the branch pool with a rotating
// start offset (avoids identical tie-breaking every subject).

const allotRows = [['Branch', 'Year', 'Section', 'Subject Code', 'Faculty Code', 'Weekly Hours', 'Primary (Y/N)', 'Locked (Y/N)']];
const facultyLoad = new Map();
for (const b of BRANCHES) {
  const pool = branchPool.get(b.code);
  const load = new Map(pool.map((c) => [c, 0]));
  let cursor = 0;
  const pick = () => {
    let best = pool[cursor % pool.length];
    let bestLoad = load.get(best);
    for (let k = 0; k < pool.length; k++) {
      const c = pool[(cursor + k) % pool.length];
      if (load.get(c) < bestLoad) { best = c; bestLoad = load.get(c); }
    }
    cursor++;
    return best;
  };
  for (let year = 1; year <= 4; year++) {
    const { theory, labs } = branchSubjects(b.code, year);
    const secs = sectionsByBranchYear.get(`${b.code}|${year}`);
    theory.forEach(([code, , hrs]) => {
      secs.forEach((sec) => {
        const fc = pick();
        allotRows.push([b.code, year, sec, code, fc, hrs, 'Y', 'N']);
        load.set(fc, load.get(fc) + hrs);
      });
    });
    labs.forEach(([code]) => {
      secs.forEach((sec) => {
        const fc = pick();
        allotRows.push([b.code, year, sec, code, fc, 1, 'Y', 'N']);
        load.set(fc, load.get(fc) + 2); // one 2-period session
      });
    });
  }
  for (const [c, l] of load) facultyLoad.set(c, l);
  // Elective-only faculty: 18 basket periods/week each (1 option x 3 slots x 6 days).
  for (let year = 1; year <= 4; year++) {
    for (const c of branchElective.get(`${b.code}|${year}`)) facultyLoad.set(c, DAYS.length);
  }
}

// ------------------------------------------------------------ fixed classes
// One CDC hour per section at P1, taught by that section's CDC allotment
// faculty. Days staggered by allotted-faculty groups.

const fixedRows = [['Branch', 'Year', 'Section', 'Subject Code', 'Faculty Code', 'Room No', 'Day', 'Period', 'Duration', 'Note']];
const cdcFacultyOf = new Map(); // "BRANCH|year|section" -> faculty code
for (const r of allotRows.slice(1)) {
  if (String(r[3]).includes('-CDC-')) cdcFacultyOf.set(`${r[0]}|${r[1]}|${r[2]}`, r[4]);
}
for (const b of BRANCHES) {
  for (let year = 1; year <= 4; year++) {
    const { theory } = branchSubjects(b.code, year);
    const cdcCode = theory[theory.length - 1][0];
    const secs = sectionsByBranchYear.get(`${b.code}|${year}`);
    secs.forEach((sec) => {
      const fc = cdcFacultyOf.get(`${b.code}|${year}|${sec}`);
      // Day is assigned in the second pass below: no two CDC sections of
      // the same faculty may share a day (solver pre-placement flags
      // faculty collisions as CDC_CONFLICT + FACULTY_TIME_CONFLICT).
      fixedRows.push([b.code, year, sec, cdcCode, fc, homeroomOf.get(sec), DAYS[0], 1, 1, 'CDC fixed class (demo)']);
    });
  }
}
// Second pass: correct days per faculty so no faculty repeats a day.
{
  const dayCursor = new Map();
  for (const r of fixedRows.slice(1)) {
    const fc = r[4];
    const used = dayCursor.get(fc) ?? new Set();
    let d = 0;
    while (used.has(d)) d = (d + 1) % DAYS.length;
    used.add(d);
    dayCursor.set(fc, used);
    r[6] = DAYS[d];
  }
}

// ---------------------------------------------------------------- electives
// FOUR baskets per branch, one per year: 3 options, 3 distinct halls,
// 3 distinct elective-only faculty per year-group - no same-slot
// collisions across years, and each year's sections block independently.

const electiveRows = [['Group', 'Branch', 'Year', 'Semester', 'Positions (5;6;7)', 'Option Subject', 'Faculty Code', 'Room No', 'Capacity', 'Eligible Sections']];
for (const b of BRANCHES) {
  for (let year = 1; year <= 4; year++) {
    const yearSections = sectionsByBranchYear.get(`${b.code}|${year}`);
    electiveSubjectsOf(b.code, year).forEach(([code], k) => {
      electiveRows.push([
        electiveGroupOf(b.code, year), b.code, year, 2 * year - 1, '5;6;7', code,
        branchElective.get(`${b.code}|${year}`)[k], `${b.roomBlock}6${year}${k}`, 70, yearSections.join(';'),
      ]);
    });
  }
}

// --------------------------------------------------------------------- sheets

const sheets = [];
const periodsDemandedPerSection = 6 * 3 + 3 * 2 + DAYS.length * 3;
if (periodsDemandedPerSection !== DAYS.length * PERIODS_PER_DAY) {
  throw new Error(`Demo workload uses ${periodsDemandedPerSection} of ${DAYS.length * PERIODS_PER_DAY} weekly periods per section.`);
}
sheets.push({ name: 'Read Me', rows: [
  ['ORQESTRA | INSTITUTION TIMETABLE DEMO'],
  ['Purpose', 'Filled sample workbook for validating imports and generating institution-wide timetables. All names and records are fictional demo data.'],
  ['Institution', INSTITUTION],
  ['Academic term', TERM],
  ['Coverage', `${BRANCHES.length} branches · 4 academic years · ${sectionRows.length} sections`],
  ['Schedule grid', `${DAYS.length} days × ${PERIODS_PER_DAY} teaching periods = ${DAYS.length * PERIODS_PER_DAY} periods per section each week`],
  ['Core demand', '6 theory subjects × 3 periods + 3 labs × 2 periods = 24 periods per section each week'],
  ['Elective demand', '3 elective positions per day × 6 days = 18 periods per section each week'],
  ['Total demand', `${periodsDemandedPerSection} periods per section each week; core plus electives exactly fills the schedule grid`],
  ['Import steps', 'Dashboard → Import Allotment Workbook → upload → review validation → confirm import.'],
  ['After import', 'The application generates one timetable per imported branch, covering that branch’s sections across all four years.'],
  ['Data sheets', 'Branches · Sections · Faculty · Subjects · Rooms · Allotment · FixedClasses · Electives · Breaks'],
  ['Faculty note', 'Weekly minimum load is intentionally blank. Weekly maximum is 24 periods; elective teachers are assigned in the Electives sheet.'],
  ['Room note', 'Theory rooms, labs, and elective halls are assigned per branch. Room capacity exceeds demo section strength.'],
] });
sheets.push({ name: 'Config', rows: [
  ['Key', 'Value'],
  ['TEMPLATE_VERSION', TEMPLATE_VERSION],
  ['TERM', TERM],
  ['WORKING_DAYS', DAYS.join(';')],
  ['PERIODS_PER_DAY', PERIODS_PER_DAY],
  ['FIRST_TEACHING_PERIOD', 1],
  ['FACULTY_CADENCE_REQUIRED', 'Y'],
  ['BREAK_COUNTS_AS_GAP', 'Y'],
  ['LAB_MAX_DURATION_PER_DAY', 3],
  ['ELECTIVE_POSITIONS', '5;6;7'],
  ['FINAL_YEAR_FREE_CLASSES', 'Y'],
  ['GENERATION_SCOPE', 'INSTITUTION'],
  ['ROOM_BINDING_MODE', 'AUTO'],
]});
sheets.push({ name: 'Branches', rows: [
  ['Branch Code', 'Branch Name', 'Years Offered (1;2;3;4)'],
  ...BRANCHES.map((b) => [b.code, b.name, '1;2;3;4']),
]});
sheets.push({ name: 'Sections', rows: [
  ['Branch', 'Year', 'Semester', 'Section', 'Strength', 'Homeroom Room No', 'Advisor Code', 'Lab Batches (A1:30;A2:30)', 'Final Year (Y/N)'],
  ...sectionRows,
]});
sheets.push({ name: 'Faculty', rows: [
  ['Code', 'Name', 'Role', 'Branches (CSE;ECE)', 'Years (2;3)', 'Staff Kind', 'Min Load/Week', 'Max Load/Week', 'Max Periods/Day', 'Unavailable (MON:P1-P2;TUE:P5)'],
  ...facultyRows,
]});
sheets.push({ name: 'Subjects', rows: [
  ['Branch', 'Code', 'Title', 'Course Code', 'Type', 'Weekly Hours', 'Duration Periods (1/2/3)', 'Lab Mode', 'Batches Per Section', 'Elective Group'],
  ...subjectRows,
]});
sheets.push({ name: 'Rooms', rows: [
  ['Room No', 'Name', 'Type', 'Capacity', 'Owning Branch'],
  ...roomRows,
]});
sheets.push({ name: 'Allotment', rows: allotRows });
sheets.push({ name: 'FixedClasses', rows: fixedRows });
sheets.push({ name: 'Electives', rows: electiveRows });
sheets.push({ name: 'Breaks', rows: [
  ['Name', 'Day', 'After Period', 'Duration'],
  ['Break', 'ALL', 2, 1],
  ['Lunch', 'ALL', 4, 1],
]});
sheets.push({ name: 'Lookups', hidden: true, rows: [
  ['Faculty Role', 'Staff Kind', 'Subject Type', 'Lab Mode', 'Room Type', 'Yes No', 'Day', 'Day or ALL', 'Generation Scope', 'Room Binding'],
  ['PROFESSOR', 'TEACHING', 'THEORY', 'PARALLEL', 'THEORY', 'Y', 'MONDAY', 'MONDAY', 'INSTITUTION', 'AUTO'],
  ['ASSOCIATE_PROFESSOR', 'LAB_INSTRUCTOR', 'LAB', 'SEQUENTIAL', 'LAB', 'N', 'TUESDAY', 'TUESDAY', 'DEPARTMENT', 'FIXED_HOMEROOM'],
  ['ASSISTANT_PROFESSOR', 'BOTH', 'ELECTIVE', '', 'GENERAL', '', 'WEDNESDAY', 'WEDNESDAY', '', ''],
  ['HOD', '', '', '', '', '', 'THURSDAY', 'THURSDAY', '', ''],
  ['PRINCIPAL', '', '', '', '', '', 'FRIDAY', 'FRIDAY', '', ''],
  ['', '', '', '', '', '', 'SATURDAY', 'SATURDAY', '', ''],
  ['', '', '', '', '', '', '', 'ALL', '', ''],
]});

// --------------------------------------------------------------------- write

const workbook = XLSX.utils.book_new();
for (const sheet of sheets) {
  const ws = XLSX.utils.aoa_to_sheet(sheet.rows);
  ws['!cols'] = Array.from({ length: Math.max(...sheet.rows.map((row) => row.length)) }, (_, col) => {
    const width = Math.max(...sheet.rows.map((row) => String(row[col] ?? '').length));
    return { wch: Math.max(12, Math.min(54, width + 2)) };
  });
  if (!['Read Me', 'Config', 'Lookups'].includes(sheet.name) && sheet.rows.length > 1) {
    ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: sheet.rows.length - 1, c: sheet.rows[0].length - 1 } }) };
  }
  XLSX.utils.book_append_sheet(workbook, ws, sheet.name);
}
workbook.Workbook = workbook.Workbook ?? {};
workbook.Workbook.Sheets = sheets.map((s) => ({ Hidden: s.hidden ? 1 : 0 }));
mkdirSync(dirname(OUTPUT), { recursive: true });
const bytes = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
writeFileSync(OUTPUT, bytes);

const loads = [...facultyLoad.entries()];
const under = loads.filter(([, l]) => l < 4).map(([c, l]) => `${c}:${l}`);
const over = loads.filter(([, l]) => l > 24).map(([c, l]) => `${c}:${l}`);
const groups = new Set(electiveRows.slice(1).map((r) => r[0])).size;
console.log(`Wrote ${OUTPUT} — ${INSTITUTION}, template v${TEMPLATE_VERSION}`);
console.log(`  branches=${BRANCHES.length} sections=${sectionRows.length} faculty=${facultyRows.length} subjects=${subjectRows.length} rooms=${roomRows.length}`);
console.log(`  allotments=${allotRows.length - 1} fixedCDC=${fixedRows.length - 1} electiveRows=${electiveRows.length - 1} (groups=${groups})`);
console.log(`  faculty load: min=${Math.min(...loads.map(([, l]) => l))} max=${Math.max(...loads.map(([, l]) => l))} under8=[${under.join(',')}] over24=[${over.join(',')}]`);
