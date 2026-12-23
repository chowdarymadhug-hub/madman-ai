package com.madman.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.time.Instant;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

@RestController
@RequestMapping("/api/v1/student")
class StudentPractice {
    private final JdbcTemplate db;
    private final StudentPortal portal;
    private final FirebaseLogin session;
    private final ObjectMapper json;

    StudentPractice(JdbcTemplate db, StudentPortal portal, FirebaseLogin session, ObjectMapper json) {
        this.db = db;
        this.portal = portal;
        this.session = session;
        this.json = json;
    }

    @PutMapping("/theme")
    Map<String,String> theme(HttpServletRequest request, @RequestBody JsonNode body) {
        session.requireCsrf(request);
        var student = portal.student(request);
        var theme = body.path("theme").asText();
        if (!"Light".equals(theme) && !"Dark".equals(theme))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose Light or Dark.");
        db.update("UPDATE students SET theme_preference=? WHERE id=?", theme, student.get("id"));
        return Map.of("theme", theme);
    }

    @Transactional
    @PostMapping("/practice")
    Map<String,Boolean> practice(HttpServletRequest request) throws Exception {
        session.requireCsrf(request);
        var student = portal.student(request);
        var id = student.get("id").toString();
        portal.allowed(request, "courses");
        portal.allowed(request, "assignments");
        portal.allowed(request, "tests");
        var branch = db.queryForObject("""
                SELECT COALESCE(branch_id,(SELECT id FROM branches ORDER BY id LIMIT 1))
                FROM students WHERE id=?
                """, String.class, id);
        if (branch == null) throw new ResponseStatusException(HttpStatus.CONFLICT, "A training centre is required.");
        addPractice(id, branch, student.get("userId"), "sql", "SQL Foundations",
                "Filtering rows", "Use WHERE to keep rows that match a condition.",
                "Write a query that selects the name of every customer in Bengaluru from a customers table.",
                "Which SQL clause filters rows?", "WHERE", "ORDER BY", "SELECT");
        addPractice(id, branch, student.get("userId"), "python", "Python Foundations",
                "Working with lists", "Python lists store ordered items. Use len(items) to count them.",
                "Write a Python function that returns the number of items in a list.",
                "Which function counts items in a list?", "len", "sum", "range");
        return Map.of("ok", true);
    }

    private void addPractice(String student, String branch, Object user, String topic, String title,
                             String lessonTitle, String lesson, String instructions, String prompt,
                             String correct, String second, String third) throws Exception {
        var course = "practice-" + topic;
        var module = course + "-module";
        var batch = course + "-batch-" + branch;
        var test = batch + "-test";
        db.update("""
                INSERT INTO courses(id,slug,name,short_description,status) VALUES(?,?,?,?, 'Draft')
                ON CONFLICT(id) DO NOTHING
                """, course, course, "Demo: " + title, lesson);
        db.update("INSERT INTO course_modules(id,course_id,title) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING",
                module, course, lessonTitle);
        db.update("""
                INSERT INTO lessons(id,module_id,title,content,published) VALUES(?,?,?,?,1)
                ON CONFLICT(id) DO NOTHING
                """, course + "-lesson", module, lessonTitle, lesson);
        db.update("""
                INSERT INTO batches(id,branch_id,course_id,name,mode,capacity,start_date,status)
                VALUES(?,?,?,'Demo practice','Online',100000,date('now'),'Active') ON CONFLICT(id) DO NOTHING
                """, batch, branch, course);
        db.update("""
                INSERT INTO student_course_grants(id,student_id,course_id,source,notes)
                VALUES(?,?,?,'Complimentary','Student practice course') ON CONFLICT(id) DO NOTHING
                """, course + "-grant-" + student, student, course);
        db.update("""
                INSERT INTO enrollments(id,student_id,course_id,batch_id,status) VALUES(?,?,?,?,'Active')
                ON CONFLICT(student_id,course_id,batch_id) DO NOTHING
                """, UUID.randomUUID().toString(), student, course, batch);
        db.update("INSERT INTO batch_students(batch_id,student_id) VALUES(?,?) ON CONFLICT DO NOTHING", batch, student);
        db.update("""
                INSERT INTO assignments(id,batch_id,title,instructions,allow_resubmit) VALUES(?,?,?,?,1)
                ON CONFLICT(id) DO NOTHING
                """, batch + "-assignment", batch, "Demo assignment: " + title, instructions);
        db.update("""
                INSERT INTO assessments(id,course_id,batch_id,title,category,duration_minutes,published,created_by)
                VALUES(?,?,?,?,'Practice',10,1,?) ON CONFLICT(id) DO NOTHING
                """, test, course, batch, "Demo test: " + title, user);
        db.update("""
                INSERT INTO assessment_questions(id,assessment_id,prompt,question_type,choices_json,correct_answer,explanation)
                VALUES(?,?,?,'MCQ',?,?,?) ON CONFLICT(id) DO NOTHING
                """, test + "-question", test, prompt, json.writeValueAsString(new String[]{second, correct, third}),
                correct, lesson);
    }

    @Transactional
    @PostMapping("/lessons/{lesson}/complete")
    Map<String,Boolean> completeLesson(HttpServletRequest request, @PathVariable String lesson) throws Exception {
        session.requireCsrf(request);
        var student = portal.allowed(request, "courses");
        var rows = db.queryForList("""
                SELECT m.course_id FROM lessons l JOIN course_modules m ON m.id=l.module_id
                WHERE l.id=? AND l.published=1 AND EXISTS (
                  SELECT 1 FROM authorized_enrollments e WHERE e.course_id=m.course_id AND e.student_id=?
                  AND e.status IN ('Active','Completed'))
                """, String.class, lesson, student);
        if (rows.isEmpty()) throw missing();
        db.update("""
                INSERT INTO lesson_progress(student_id,lesson_id,completed_at,progress_percent)
                VALUES(?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),100)
                ON CONFLICT(student_id,lesson_id) DO UPDATE SET completed_at=excluded.completed_at,progress_percent=100
                """, student, lesson);
        db.update("""
                UPDATE enrollments SET progress_percent=(
                  SELECT ROUND(100.0*COUNT(p.lesson_id)/COUNT(*))
                  FROM lessons l JOIN course_modules m ON m.id=l.module_id
                  LEFT JOIN lesson_progress p ON p.lesson_id=l.id AND p.student_id=? AND p.progress_percent=100
                  WHERE m.course_id=? AND l.published=1
                ) WHERE student_id=? AND course_id=? AND status IN ('Active','Completed')
                """, student, rows.getFirst(), student, rows.getFirst());
        return Map.of("ok", true);
    }

    @GetMapping("/assignments/{assignment}/questions")
    Map<String,Object> assignmentQuestions(HttpServletRequest request,
                                           @PathVariable String assignment) throws Exception {
        var student = portal.allowed(request, "assignments");
        var settings = assignment(assignment, student);
        var questions = db.queryForList("""
                SELECT q.id,q.prompt,q.question_type AS questionType,q.choices_json AS choices,q.points,
                  a.answer,a.is_correct AS isCorrect
                FROM assignment_questions q LEFT JOIN assignment_question_answers a ON a.question_id=q.id AND a.student_id=?
                WHERE q.assignment_id=? ORDER BY q.position,q.id
                """, student, assignment);
        for (var question : questions) question.put("choices", json.readTree((String) question.get("choices")));
        return Map.of("assignment", settings, "questions", questions);
    }

    @Transactional
    @PostMapping("/assignments/{assignment}/questions/{question}/answer")
    Map<String,Boolean> answerAssignment(HttpServletRequest request, @PathVariable String assignment,
                                        @PathVariable String question, @RequestBody JsonNode body) throws Exception {
        session.requireCsrf(request);
        var student = portal.allowed(request, "assignments");
        var settings = assignment(assignment, student);
        var rows = db.queryForList("""
                SELECT question_type,choices_json,correct_answer FROM assignment_questions WHERE id=? AND assignment_id=?
                """, question, assignment);
        if (rows.isEmpty()) throw missing();
        var record = rows.getFirst();
        var answer = body.path("answer").asText().strip();
        var choices = json.readTree((String) record.get("choices_json"));
        if (answer.isEmpty() || answer.length()>12000 || ("MCQ".equals(record.get("question_type")) &&
                !java.util.stream.StreamSupport.stream(choices.spliterator(), false).anyMatch(choice -> answer.equals(choice.asText()))))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose or enter a valid answer.");
        var correct = normalize(answer).equals(normalize((String) record.get("correct_answer")));
        var saved = db.update("""
                INSERT INTO assignment_question_answers(question_id,student_id,answer,is_correct) VALUES(?,?,?,?)
                ON CONFLICT(question_id,student_id) DO UPDATE SET answer=excluded.answer,
                  is_correct=excluded.is_correct,answered_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
                WHERE ?
                """, question, student, answer, correct, settings.get("allowResubmit"));
        if (saved==0) throw new ResponseStatusException(HttpStatus.CONFLICT, "Resubmission is disabled.");
        return Map.of("correct", correct);
    }

    private Map<String,Object> assignment(String assignment, Object student) {
        var rows = db.queryForList("""
                SELECT a.id,a.title,a.allow_resubmit AS allowResubmit,julianday(a.due_at)<julianday('now') AS late
                FROM assignments a JOIN authorized_batch_students s ON s.batch_id=a.batch_id
                WHERE a.id=? AND s.student_id=? AND s.status='Active'
                """, assignment, student);
        if (rows.isEmpty()) throw missing();
        return rows.getFirst();
    }

    @Transactional
    @PostMapping("/assignments/{assignment}/submissions")
    Map<String,String> submitAssignment(HttpServletRequest request, @PathVariable String assignment,
                                       @RequestBody JsonNode body) throws Exception {
        session.requireCsrf(request);
        var student = portal.allowed(request, "assignments");
        var answer = body.path("answerText").asText().strip();
        if (answer.isEmpty() || answer.length()>12000)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Enter an answer up to 12,000 characters.");
        var settings = assignment(assignment, student);
        var previous = db.queryForList("""
                SELECT id FROM assignment_submissions WHERE assignment_id=? AND student_id=? ORDER BY submitted_at DESC LIMIT 1
                """, String.class, assignment, student);
        var status = Integer.valueOf(1).equals(settings.get("late")) ? "Late" : "Submitted";
        if (!previous.isEmpty()) {
            if (((Number) settings.get("allowResubmit")).intValue()==0)
                throw new ResponseStatusException(HttpStatus.CONFLICT, "Resubmission is disabled.");
            db.update("""
                    UPDATE assignment_submissions SET answer_text=?,status=?,file_id=NULL,score=NULL,feedback=NULL,
                      reviewed_by=NULL,reviewed_at=NULL,submitted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?
                    """, answer, status, previous.getFirst());
        } else {
            db.update("""
                    INSERT INTO assignment_submissions(id,assignment_id,student_id,answer_text,status) VALUES(?,?,?,?,?)
                    """, UUID.randomUUID().toString(), assignment, student, answer, status);
        }
        return Map.of("status", status);
    }

    @PostMapping("/tests/{test}/attempts")
    Map<String,String> startTest(HttpServletRequest request, @PathVariable String test) throws Exception {
        session.requireCsrf(request);
        var student = portal.allowed(request, "tests");
        var id = UUID.randomUUID().toString();
        int created = db.update("""
                INSERT INTO assessment_attempts(id,assessment_id,student_id,expires_at)
                SELECT ?,a.id,?,strftime('%Y-%m-%dT%H:%M:%fZ','now','+'||a.duration_minutes||' minutes')
                FROM assessments a WHERE a.id=? AND a.published=1
                  AND EXISTS(SELECT 1 FROM assessment_questions WHERE assessment_id=a.id)
                  AND (a.course_id IS NULL OR EXISTS(SELECT 1 FROM authorized_enrollments
                    WHERE student_id=? AND course_id=a.course_id AND status IN ('Active','Completed')))
                  AND (a.batch_id IS NULL OR EXISTS(SELECT 1 FROM authorized_batch_students
                    WHERE student_id=? AND batch_id=a.batch_id AND status='Active'))
                """, id, student, test, student, student);
        if (created == 0) throw missing();
        return Map.of("id", id);
    }

    @Transactional
    @GetMapping("/tests/attempts/{id}")
    Map<String,Object> testAttempt(HttpServletRequest request, @PathVariable String id) throws Exception {
        var student = portal.allowed(request, "tests");
        var attempt = attempt(id, student);
        if (attempt.get("submittedAt")==null && expired(attempt)) attempt = finish(id, student, attempt);
        var done = attempt.get("submittedAt")!=null;
        var questions = db.queryForList("""
                SELECT q.id,q.prompt,q.question_type AS questionType,q.choices_json AS choices,q.points,
                  a.answer,a.marked_for_review AS markedForReview,a.is_correct AS isCorrect,
                  CASE WHEN ? THEN q.explanation ELSE '' END AS explanation
                FROM assessment_questions q LEFT JOIN assessment_answers a ON a.question_id=q.id AND a.attempt_id=?
                WHERE q.assessment_id=? ORDER BY q.position,q.id
                """, done, id, attempt.get("assessmentId"));
        for (var question : questions) question.put("choices", json.readTree((String) question.get("choices")));
        return Map.of("attempt", attempt, "questions", questions);
    }

    @PutMapping("/tests/attempts/{id}/answers/{question}")
    Map<String,Boolean> answer(HttpServletRequest request, @PathVariable String id, @PathVariable String question,
                              @RequestBody JsonNode body) throws Exception {
        session.requireCsrf(request);
        var student = portal.allowed(request, "tests");
        var answer = body.path("answer").asText();
        if (answer.length()>12000) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Answer is too long.");
        int saved = db.update("""
                INSERT INTO assessment_answers(attempt_id,question_id,answer,marked_for_review)
                SELECT a.id,q.id,?,? FROM assessment_attempts a JOIN assessment_questions q ON q.assessment_id=a.assessment_id
                WHERE a.id=? AND a.student_id=? AND q.id=? AND a.submitted_at IS NULL AND
                  julianday(a.expires_at)>julianday('now')
                ON CONFLICT(attempt_id,question_id) DO UPDATE SET
                  answer=excluded.answer,marked_for_review=excluded.marked_for_review
                """, answer, body.path("markedForReview").asBoolean(), id, student, question);
        if (saved==0) {
            attempt(id, student);
            throw new ResponseStatusException(HttpStatus.CONFLICT, "The answer could not be saved. Check the test timer.");
        }
        return Map.of("ok", true);
    }

    @Transactional
    @PostMapping("/tests/attempts/{id}/submit")
    Map<String,Object> submitTest(HttpServletRequest request, @PathVariable String id) throws Exception {
        session.requireCsrf(request);
        var student = portal.allowed(request, "tests");
        return finish(id, student, attempt(id, student));
    }

    private Map<String,Object> attempt(String id, Object student) {
        var rows = db.queryForList("""
                SELECT id,assessment_id AS assessmentId,expires_at AS expiresAt,submitted_at AS submittedAt,
                  score,max_score AS maxScore,status FROM assessment_attempts WHERE id=? AND student_id=?
                """, id, student);
        if (rows.isEmpty()) throw missing();
        return rows.getFirst();
    }

    private Map<String,Object> finish(String id, Object student, Map<String,Object> attempt) {
        if (attempt.get("submittedAt")!=null) return attempt;
        var questions = db.queryForList("""
                SELECT q.id,q.correct_answer,q.points,a.answer FROM assessment_questions q
                LEFT JOIN assessment_answers a ON a.question_id=q.id AND a.attempt_id=?
                WHERE q.assessment_id=?
                """, id, attempt.get("assessmentId"));
        int score=0, maximum=0;
        for (var question : questions) {
            var points = ((Number) question.get("points")).intValue();
            maximum += points;
            var answer = (String) question.get("answer");
            var correct = answer!=null && !answer.isBlank() &&
                    normalize(answer).equals(normalize((String) question.get("correct_answer")));
            if (correct) score += points;
            db.update("UPDATE assessment_answers SET is_correct=? WHERE attempt_id=? AND question_id=?",
                    correct, id, question.get("id"));
        }
        db.update("""
                UPDATE assessment_attempts SET score=?,max_score=?,status=?,
                  submitted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND submitted_at IS NULL
                """, score, maximum, expired(attempt) ? "Auto Submitted" : "Submitted", id);
        return attempt(id, student);
    }

    private static boolean expired(Map<String,Object> attempt) {
        return !Instant.parse((String) attempt.get("expiresAt")).isAfter(Instant.now());
    }

    private static String normalize(String answer) {
        return answer.strip().replaceAll("\\s+", " ").toLowerCase(Locale.ROOT);
    }

    private static ResponseStatusException missing() {
        return new ResponseStatusException(HttpStatus.NOT_FOUND, "This learning record is unavailable.");
    }
}
