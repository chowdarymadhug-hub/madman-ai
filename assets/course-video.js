(() => {
  const page = document.querySelector('#page');
  const pages = new Set(['trainer', 'upload', 'courses', 'course', 'checkout', 'watch']);
  const lessons = ['Welcome and prerequisites', 'Build your first data pipeline', 'Monitor and troubleshoot a pipeline'];
  const course = 'AWS Data Engineering';
  const price = '₹999';
  let previewAccess = false;
  let localVideo = '';
  let draft = null;

  const link = (route, label, style = 'btn') => `<a class="${style}" href="#${route}">${label}</a>`;
  const title = (heading, text) => `<header class="intro"><h1>${heading}</h1><p>${text}</p></header>`;
  const lessonList = () => lessons.map((name, index) =>
    `<div class="lesson"><span>${name}</span><small>${previewAccess ? 'Available' : 'Locked'}</small></div>`).join('');
  const cover = '<img class="cover" src="images/course-ai-ml.png" alt="Technology training course">';
  const studentNotice = '<p class="notice">Preview only. Payments are disabled and no course access is granted.</p>';

  function render() {
    const requested = location.hash.slice(1);
    let route = pages.has(requested) ? requested : 'courses';
    if (route === 'watch' && !previewAccess) route = 'course';
    const trainer = route === 'trainer' || route === 'upload';
    document.body.dataset.previewRole = trainer ? 'trainer' : 'student';
    document.querySelector('#portal').textContent = trainer ? 'Trainer portal' : 'Student portal';
    document.querySelector('#portal-home').href = trainer ? '/trainer-access' : '/student-access';
    const nav = trainer ? [['trainer', 'Course videos'], ['upload', 'Upload a lesson']] : [['courses', 'My courses'], ['course', 'Course details']];
    document.querySelector('#nav').innerHTML = nav.map(([key, label]) =>
      `<a href="#${key}"${route === key ? ' aria-current="page"' : ''}>${label}</a>`).join('');

    if (route === 'trainer') {
      page.innerHTML = title('Course videos', 'Manage recorded lessons for your assigned courses.') +
        `<div class="card pad stack"><div class="row"><h2>${course}</h2>${link('upload', 'Upload a lesson')}</div><div id="local-draft"><p>Your preview uploads appear here.</p></div></div>`;
      if (draft) {
        const row = document.createElement('p');
        row.textContent = draft.name + ' · ' + draft.course + ' · Local draft';
        document.querySelector('#local-draft').replaceChildren(row);
      }
    }

    if (route === 'upload') {
      page.innerHTML = title('Upload a course video', 'Add an MP4 lesson and preview it before publishing.') + `
        <div class="grid">
          <form class="card pad fields" id="lesson-form">
            <label>Course<select name="course" required><option value="">Select a course</option><option>${course}</option><option>Azure Data Engineering</option></select></label>
            <label>Lesson title<input name="name" maxlength="120" placeholder="Build your first data pipeline" required></label>
            <label>Description<textarea name="description" maxlength="1200" placeholder="What will students learn in this lesson?" required></textarea></label>
            <label>MP4 video<input name="video" type="file" accept="video/mp4,.mp4" required></label>
            <div class="row"><button class="btn">Save preview draft</button>${link('trainer', 'Cancel', 'btn secondary')}</div>
            <div id="upload-status" role="status"></div>
          </form>
          <section class="card pad"><h2>Video preview</h2><div class="player" id="upload-preview"><span>Select an MP4 to preview it.</span></div><p class="help">This page previews the video in your browser. Cloud upload and publishing will be available after storage is connected.</p></section>
        </div>`;
      const form = document.querySelector('#lesson-form');
      const input = form.elements.video;
      function updateVideo() {
        if (localVideo) URL.revokeObjectURL(localVideo);
        localVideo = '';
        const file = input.files[0];
        input.setCustomValidity(file && !/\.mp4$/i.test(file.name) ? 'Choose an MP4 video.' : '');
        const container = document.querySelector('#upload-preview');
        container.textContent = '';
        if (!file || !input.validity.valid) {
          container.textContent = 'Select an MP4 to preview it.';
          return;
        }
        localVideo = URL.createObjectURL(file);
        const player = document.createElement('video');
        player.controls = true;
        player.preload = 'metadata';
        player.src = localVideo;
        player.setAttribute('aria-label', 'Selected lesson preview');
        container.append(player);
      }
      input.addEventListener('change', updateVideo);
      form.addEventListener('submit', event => {
        event.preventDefault();
        if (!localVideo || !form.reportValidity()) return;
        draft = {name: form.elements.name.value.trim(), course: form.elements.course.value};
        document.querySelector('#upload-status').textContent = 'Preview draft saved for this visit.';
      });
    }

    if (route === 'courses') {
      page.innerHTML = title('My courses', 'Browse your courses and watch lessons in the student portal.') +
        `<div class="grid"><article class="card">${cover}<div class="pad"><span class="pill ${previewAccess ? 'ready' : ''}">${previewAccess ? 'Preview unlocked' : 'Locked'}</span><h2>${course}</h2><p>Learn to build and operate data pipelines on AWS.</p>${link(previewAccess ? 'watch' : 'course', previewAccess ? 'Continue learning' : 'View course')}</div></article></div>`;
    }

    if (route === 'course') {
      page.innerHTML = title(course, 'Build practical cloud data engineering skills with recorded lessons.') +
        `<div class="grid"><section class="card">${cover}<div class="pad"><h2>Course lessons</h2>${lessonList()}</div></section><section class="card pad"><span class="pill ${previewAccess ? 'ready' : ''}">${previewAccess ? 'Preview unlocked' : 'Subscription required'}</span><div class="price">${price}<small class="help"> / month · sample price</small></div><p>Access the recorded lessons during an active course subscription.</p>${link(previewAccess ? 'watch' : 'checkout', previewAccess ? 'Watch lessons' : 'Review subscription')}</section></div>`;
    }

    if (route === 'checkout') {
      page.innerHTML = title('Review subscription', 'Review the course and subscription before payment.') + studentNotice +
        `<div class="grid"><section class="card pad"><h2>${course}</h2><p>Monthly course access includes all recorded lessons.</p><div class="lesson"><span>Subscription total</span><strong>${price} / month</strong></div></section><section class="card pad stack"><h2>Payment</h2><button class="btn" id="preview-unlock">Preview unlocked experience</button>${link('course', 'Back to course', 'btn secondary')}</section></div>`;
      document.querySelector('#preview-unlock').addEventListener('click', () => {
        previewAccess = true;
        location.hash = 'watch';
      });
    }

    if (route === 'watch') {
      page.innerHTML = title(course, 'Watch lessons in your student portal.') +
        `<div class="grid"><section class="card"><div class="player"><span>Video playback preview<br><small>A published lesson will play here after storage is connected.</small></span></div><div class="pad"><h2 id="current-lesson">${lessons[0]}</h2><p>Preview access for this visit.</p></div></section><section class="card pad"><h2>Lessons</h2>${lessons.map((name, index) => `<button class="lesson" data-lesson="${index}" aria-current="${index === 0}">${name}</button>`).join('')}</section></div>`;
      for (const button of page.querySelectorAll('[data-lesson]')) {
        button.addEventListener('click', () => {
          for (const lesson of page.querySelectorAll('[data-lesson]')) lesson.setAttribute('aria-current', String(lesson === button));
          document.querySelector('#current-lesson').textContent = lessons[Number(button.dataset.lesson)];
        });
      }
    }
    document.title = page.querySelector('h1').textContent + ' | MADMAN AI';
    page.focus();
  }

  window.addEventListener('hashchange', () => {
    if (localVideo) URL.revokeObjectURL(localVideo);
    localVideo = '';
    render();
  });
  render();
})();
