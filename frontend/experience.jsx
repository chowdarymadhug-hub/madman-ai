import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';

const shortcuts = ['Data engineering', 'Cloud', 'Python'];

function CourseFinder() {
  const [query, setQuery] = useState('');

  function findCourses(value) {
    const input = document.querySelector('#courseSearch');
    const category = document.querySelector('#courseCategory');
    const level = document.querySelector('#courseLevel');
    if (!input || !category || !level) return;
    category.selectedIndex = 0;
    level.selectedIndex = 0;
    input.value = value.trim();
    document.querySelector('#mainNav [data-page="courses"]')?.click();
    input.dispatchEvent(new Event('input', {bubbles: true}));
    input.focus({preventScroll: true});
  }

  return (
    <div className="course-finder rounded-2xl border p-5 sm:p-6">
      <div>
        <h2>Find your next course</h2>
        <p>Search by course, skill, or tool.</p>
      </div>
      <div>
        <form className="flex flex-wrap gap-2" role="search" onSubmit={event => {
          event.preventDefault();
          findCourses(query);
        }}>
          <label className="sr-only" htmlFor="quick-course-search">Search courses</label>
          <input className="finder-input min-w-0 flex-1" id="quick-course-search" type="search"
                 placeholder="e.g. AWS, Python, Spark" value={query} onChange={event => setQuery(event.target.value)} />
          <button className="btn" type="submit">Find courses <span aria-hidden="true">→</span></button>
        </form>
        <div className="finder-shortcuts flex flex-wrap gap-2" aria-label="Popular searches">
          {shortcuts.map(skill => <button key={skill} type="button" onClick={() => findCourses(skill)}>{skill}</button>)}
        </div>
      </div>
    </div>
  );
}

const finder = document.querySelector('#courseFinder');
if (finder) createRoot(finder).render(<CourseFinder />);

const nav = document.querySelector('#mainNav');
const toggle = document.querySelector('#mobileNavBtn');
if (nav && toggle) {
  const sync = () => {
    toggle.setAttribute('aria-expanded', String(nav.classList.contains('open')));
    nav.querySelectorAll('[data-page]').forEach(button => {
      if (button.classList.contains('active')) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
  };
  const observer = new MutationObserver(sync);
  observer.observe(nav, {attributes:true, attributeFilter:['class'], subtree:true});
  toggle.setAttribute('aria-controls', nav.id);
  toggle.setAttribute('aria-label', 'Toggle main navigation');
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && nav.classList.contains('open')) {
      nav.classList.remove('open');
      toggle.focus();
    }
  });
  sync();
}

const workspace = document.querySelector('#dashContent');
if (workspace) {
  const makeTablesScrollable = () => {
    for (const table of workspace.querySelectorAll('table')) {
      if (table.closest('.role-table-scroll')) continue;
      const wrapper = document.createElement('div');
      wrapper.className = 'role-table-scroll';
      wrapper.setAttribute('role', 'region');
      wrapper.setAttribute('aria-label', table.caption?.textContent.trim() || 'Table');
      wrapper.tabIndex = 0;
      table.before(wrapper);
      wrapper.append(table);
    }
  };
  new MutationObserver(makeTablesScrollable).observe(workspace, {childList:true, subtree:true});
  makeTablesScrollable();
}
