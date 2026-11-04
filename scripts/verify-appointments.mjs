#!/usr/bin/env node
import './load-env.mjs';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { pgConnection } from '../lib/pgConnection.ts';

// All fixtures live in a newly-created database, never in the source database.
const source = process.env.SOURCE_DATABASE_URL ?? process.env.DATABASE_URL;
if (!source) throw new Error('SOURCE_DATABASE_URL or DATABASE_URL is required');
const temporary = `appointments_check_${Date.now()}_${process.pid}`;
const target = new URL(source);
target.pathname = `/${temporary}`;
process.env.DATABASE_URL = target.toString();
const admin = new Client(pgConnection(source));
let db;
let blocker;
let created = false;
try {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${temporary}`);
  created = true;
  db = await import('../lib/db.ts');
  await db.ensureSchema();
  const pool = db.getPool();
  blocker = new Client(pgConnection(target.toString()));
  await blocker.connect();
  await pool.query("INSERT INTO settings(key,value) VALUES ('clinic.chairs','2') ON CONFLICT(key) DO UPDATE SET value='2'");
  const { rows: [patient] } = await pool.query("INSERT INTO patients(patient_number,full_name) VALUES ('SYNTHETIC-APPOINTMENT','Synthetic appointment patient') RETURNING id");
  const { rows: [doctor] } = await pool.query("INSERT INTO parties(name,kind) VALUES ('Synthetic doctor','doctor') RETURNING id");
  const base = { patientId: patient.id, time: '10:00', durationMinutes: 30, chair: null, doctorId: null, note: null };
  const book = (date, extra = {}) => db.createAppointment({ ...base, date, ...extra });
  const move = (id, date, extra = {}) => db.updateAppointmentSchedule({ id, date, time: '10:00', durationMinutes: 30, chair: null, doctorId: null, appointmentType: null, ...extra });
  async function race(date, jobs, expected) {
    // Hold the real database lock until at least two writers are queued. This
    // makes the empty-day race deterministic, rather than relying on timing.
    await blocker.query('BEGIN');
    await blocker.query("SELECT pg_advisory_xact_lock(41002, $1::date - DATE '2000-01-01')", [date]);
    const pending = Promise.allSettled(jobs.map((job) => job()));
    try {
      let queued = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        const { rows: [row] } = await blocker.query("SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory' AND NOT granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())");
        if (row.n >= 2) { queued = true; break; }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.ok(queued, 'two writers must wait on the same stable day lock');
    } finally {
      await blocker.query('ROLLBACK');
    }
    const results = await pending;
    assert.equal(results.filter((r) => r.status === 'fulfilled' && r.value).length, expected);
    for (const result of results.filter((r) => r.status === 'rejected')) {
      assert.ok(result.reason instanceof db.AppointmentConflictError, result.reason?.stack);
    }
    return results;
  }
  await race('2035-01-01', Array.from({ length: 12 }, () => () => book('2035-01-01', { chair: 1 })), 1);
  console.log('PASS simultaneous create/create, same chair, empty day');
  await race('2035-01-02', [() => book('2035-01-02', { chair: 1, doctorId: doctor.id }), () => book('2035-01-02', { chair: 2, doctorId: doctor.id })], 1);
  console.log('PASS doctor overlap across different chairs');
  await race('2035-01-03', Array.from({ length: 12 }, () => () => book('2035-01-03')), 2);
  console.log('PASS unassigned appointments respect total capacity');
  const original = await book('2035-01-04', { chair: 1 });
  await race('2035-01-05', [() => book('2035-01-05', { chair: 1 }), () => move(original.id, '2035-01-05', { chair: 1 })], 1);
  console.log('PASS create/reschedule share the lock');
  const first = await book('2035-01-06', { doctorId: doctor.id });
  const second = await book('2035-01-07', { doctorId: doctor.id });
  await race('2035-01-08', [() => move(first.id, '2035-01-08', { doctorId: doctor.id }), () => move(second.id, '2035-01-08', { doctorId: doctor.id })], 1);
  console.log('PASS concurrent reschedules cannot double-book a doctor');
  await book('2035-01-09', { chair: 1, doctorId: doctor.id });
  await book('2035-01-09', { time: '10:30', chair: 1, doctorId: doctor.id });
  await assert.rejects(book('2035-01-09', { time: '10:15', chair: 1 }), db.AppointmentConflictError);
  console.log('PASS back-to-back appointments accepted, partial overlap rejected');
  for (const [index, status] of ['cancelled', 'done', 'no_show'].entries()) {
    const date = `2035-02-0${index + 1}`;
    const old = await book(date, { chair: 1, doctorId: doctor.id });
    await db.setAppointmentStatus(old.id, status);
    const replacement = await book(date, { chair: 1, doctorId: doctor.id });
    assert.ok(replacement);
    assert.equal(await move(old.id, '2035-02-10'), null);
  }
  const arrived = await book('2035-02-11', { chair: 1 });
  await db.setAppointmentStatus(arrived.id, 'arrived');
  await assert.rejects(book('2035-02-11', { chair: 1 }), db.AppointmentConflictError);
  assert.ok(await move(arrived.id, '2035-02-11', { chair: 1 }));
  console.log('PASS inactive statuses free capacity; arrived occupies it; reschedule excludes itself');
  const { rows: [visit] } = await pool.query("INSERT INTO visits(patient_name,patient_id) VALUES ('Synthetic visit',$1) RETURNING id", [patient.id]);
  const { rows: [request] } = await pool.query("INSERT INTO booking_requests(full_name,phone) VALUES ('Synthetic request','000000000') RETURNING id");
  await book('2035-03-01'); // leave exactly one free place
  await race('2035-03-01', [
    () => book('2035-03-01'),
    () => db.createNextSession({ visitId: visit.id, date: '2035-03-01', time: '10:00', durationMinutes: 30, phone: null, note: null }),
    () => db.confirmBookingRequest({ id: request.id, date: '2035-03-01', time: '10:00', durationMinutes: 30 }),
  ], 1);
  assert.equal((await db.listAppointmentsByDate('2035-03-01')).length, 2);
  console.log('PASS all booking entry points compete for the same remaining capacity');
  await assert.rejects(book('2035-04-01', { patientId: -1 }), /foreign key/i);
  assert.ok(await book('2035-04-01'));
  console.log('PASS failed insert rolls back and releases scheduling lock');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await blocker?.end();
  if (db) await db.getPool().end();
  // pool.end() can resolve while its sockets are still closing. A normal DROP
  // waits for those backends; FORCE can terminate them and emit an unhandled
  // pool error after every appointment assertion has already passed.
  if (created) await admin.query(`DROP DATABASE ${temporary}`);
  await admin.end();
}
