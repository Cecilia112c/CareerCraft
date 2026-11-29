const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const dir = path.join(root, 'docs/showcase');
const template = fs.readFileSync(path.join(dir, 'CareerCraft-introduction.template.html'), 'utf8');
const output = template.includes('__DASHBOARD__') ? template.replace('__DASHBOARD__', 'data:image/png;base64,' + fs.readFileSync(path.join(root, 'backend/data/ts-verification/dashboard.png')).toString('base64')) : template;
fs.writeFileSync(path.join(dir, 'CareerCraft-introduction.html'), output);
console.log('Standalone HTML generated.');
