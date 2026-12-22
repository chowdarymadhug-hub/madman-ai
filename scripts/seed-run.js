import '../src/database/migrate.js';
import { seedDatabase } from './seed.js';
import { closeDatabase } from '../src/database/connection.js';
seedDatabase();
console.log('Seeded roles, permissions, institute centre, and public course catalogue. No learner or payment records were created.');
closeDatabase();
