import { chromium } from 'playwright';
import dotenv from 'dotenv';
import fs from 'fs';

dotenv.config();

const RUN_LOG_PATH = '/Users/sheepqueen422/Desktop/dmv_bot_run_log.txt';

function appendRunLog(status, detail = '') {
  const now = new Date();
  const timestamp = now.toLocaleString('en-US', { hour12: true });
  const line = `[${timestamp}] ${status}${detail ? ' | ' + detail : ''}\n`;

  try {
    fs.appendFileSync(RUN_LOG_PATH, line, 'utf8');
  } catch (error) {
    console.error('Failed to write run log:', error);
  }
}

function parseDateOnly(dateString, envName) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateString);

  if (!match) {
    throw new Error(`${envName} in .env is invalid. Use YYYY-MM-DD format.`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const date = new Date(year, month - 1, day);

  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    throw new Error(`${envName} in .env is invalid. Use a real calendar date.`);
  }

  return date;
}

function extractDayNumber(label) {
  const match = label.match(/^(\d+)\s*Open Times$/i) || label.match(/^(\d+)/);
  if (!match) return null;
  const day = Number(match[1]);
  return Number.isNaN(day) ? null : day;
}

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function main() {
  const browser = await chromium.launch({
    headless: process.env.HEADLESS === 'true',
    slowMo: process.env.DEBUG_MODE === 'true' ? 300 : 0
  });

  const forceCloseTimer = setTimeout(async () => {
    console.error('Force closing browser after 14 minutes.');
    appendRunLog('STUCK_OR_TIMEOUT', 'Force closed after 14 minutes');
    await browser.close().catch(() => {});
    process.exit(1);
  }, 14 * 60 * 1000);

  const page = await browser.newPage();

  try {
    const locationName = process.env.DMV_LOCATION_NAME || 'Poway';
    const startDate = parseDateOnly(process.env.DATE_START, 'DATE_START');
    const endDate = parseDateOnly(process.env.DATE_END, 'DATE_END');

    console.log('DMV_ZIP =', process.env.DMV_ZIP);
    console.log('DMV_LOCATION_NAME =', locationName);
    console.log('Start date (inclusive) =', startDate.toDateString());
    console.log('End date (inclusive) =', endDate.toDateString());

    console.log('1. Opening DMV page...');
    await page.goto('https://www.dmv.ca.gov/portal/appointments/select-appointment-type/', {
      waitUntil: 'domcontentloaded'
    });

    console.log('2. Clicking appointment type...');
    await page.getByText('Select').nth(3).click();

    console.log('3. Filling license number...');
    const licenseBox = page.getByRole('textbox', { name: /driver's license or permit/i });
    await licenseBox.waitFor({ state: 'visible', timeout: 15000 });
    await licenseBox.fill(process.env.DMV_LICENSE);

    console.log('4. Filling date of birth...');
    const dobBox = page.getByRole('textbox', { name: /date of birth/i });
    await dobBox.waitFor({ state: 'visible', timeout: 15000 });
    await dobBox.fill(process.env.DMV_DOB);

    console.log('5. Clicking "Make an Appointment"...');
    await page.getByRole('button', { name: /make an appointment/i }).click();
    await page.waitForTimeout(3000);

    console.log('6. Waiting for location search page...');
    const locationBox = page.getByRole('textbox', { name: /city|zip code/i }).first();

    console.log('7. Filling ZIP code...');
    await locationBox.click();
    await locationBox.fill('');
    await locationBox.fill(process.env.DMV_ZIP);
    await locationBox.press('Enter');

    console.log('8. Waiting briefly for ZIP search results...');
    await page.waitForTimeout(1000);

    console.log('9. Printing location search page text...');
    const bodyText = await page.locator('body').innerText();
    console.log(bodyText);

    console.log(`10. Looking for the ${locationName} location card...`);
    const locationCard = page.locator('section, article, div').filter({
      hasText: new RegExp(locationName, 'i')
    }).first();
    await locationCard.waitFor({ state: 'visible', timeout: 10000 });

    console.log(`11. Looking for "Select Location" inside the ${locationName} card...`);
    const selectLocationButton = locationCard.getByRole('button', { name: /select location/i });

    const isDisabled = await selectLocationButton.isDisabled().catch(() => false);
    console.log('Is "Select Location" disabled?', isDisabled);

    if (isDisabled) {
    throw new Error('"Select Location" button is visible but still disabled.');
    }

    await selectLocationButton.click();

    console.log('13. Waiting for calendar page URL or calendar content...');
    try {
      await page.waitForURL(/select-date/, { timeout: 10000 });
    } catch {
      console.log('URL did not change to /select-date within 10s. Checking page content instead...');
    }

    await page.waitForTimeout(2000);

    console.log('Current URL after clicking Select Location:', page.url());

    const pageTextAfterSelectLocation = await page.locator('body').innerText();
    console.log(pageTextAfterSelectLocation);

    if (
      !/select-date/.test(page.url()) &&
      !/loading dates|open times|appointment date selection page|choose an appointment from the available date and time/i.test(pageTextAfterSelectLocation)
    ) {
      throw new Error('Did not reach the calendar page after clicking Select Location.');
    }

    console.log('14. Waiting for calendar data to load...');
    const loadingLocator = page.getByText(/loading dates/i).first();

    try {
      await loadingLocator.waitFor({ state: 'visible', timeout: 5000 });
      console.log('"Loading dates..." is visible. Waiting for it to disappear...');
      await loadingLocator.waitFor({ state: 'hidden', timeout: 20000 });
      console.log('"Loading dates..." disappeared.');
    } catch {
      console.log('"Loading dates..." not visible or already gone. Continuing...');
    }

    console.log('15. Waiting for any "Open Times" date button...');
    await page.getByRole('button', { name: /open times/i }).first().waitFor({
      state: 'visible',
      timeout: 20000
    });

    console.log('16. Printing calendar page text...');
    const resultText = await page.locator('body').innerText();
    console.log(resultText);

    console.log('17. Listing visible calendar buttons...');
    const openTimeButtons = page.getByRole('button', { name: /open times/i });
    const openTimeCount = await openTimeButtons.count();
    console.log('Number of "Open Times" buttons found:', openTimeCount);

    if (openTimeCount === 0) {
      appendRunLog('NO_AVAILABILITY', 'No Open Times buttons found on calendar page');
      return;
    }

    console.log('18. Filtering available dates by range...');
    const candidateButtons = [];

    for (let i = 0; i < openTimeCount; i++) {
      const button = openTimeButtons.nth(i);
      const label = (await button.innerText()).trim();

      const dayNumber = extractDayNumber(label);
      if (dayNumber === null) {
        console.log(`Skipping button with unrecognized label: ${label}`);
        continue;
      }

      const candidateDate = new Date(
        startDate.getFullYear(),
        startDate.getMonth(),
        dayNumber
      );

      console.log(`Found candidate date: ${candidateDate.toDateString()} | Label: ${label}`);

      if (candidateDate >= startDate && candidateDate <= endDate) {
        candidateButtons.push({
          label,
          date: candidateDate,
          button
        });
      }
    }

    if (candidateButtons.length === 0) {
      appendRunLog(
        'NO_AVAILABILITY',
        `No Open Times between ${startDate.toDateString()} and ${endDate.toDateString()}`
      );
      return;
    }

    candidateButtons.sort((a, b) => a.date - b.date);
    const selected = candidateButtons[0];

    console.log(
      '19. Selected earliest allowed date:',
      selected.date.toDateString(),
      '| Label:',
      selected.label
    );

    console.log('20. Clicking the earliest allowed date button...');
    await selected.button.click();

    console.log('21. Waiting for time selection UI...');
    await page.getByRole('heading', { name: /choose an appointment time/i }).waitFor({
      state: 'visible',
      timeout: 20000
    });

    await page.locator('text=/\\b\\d{1,2}:\\d{2}\\s?(AM|PM)\\b/i').first().waitFor({
      state: 'visible',
      timeout: 20000
    });

    console.log('22. Current URL after clicking the date:');
    console.log(page.url());

    console.log('23. Printing time selection page text...');
    const timePageText = await page.locator('body').innerText();
    console.log(timePageText);

    console.log('24. Looking for available time slot texts...');
    const pageTextForSlots = await page.locator('body').innerText();
    const rawMatches = pageTextForSlots.match(/\b\d{1,2}:\d{2}\s?(AM|PM)\b/gi) || [];
    const slotLabels = [...new Set(rawMatches.map(t => t.trim()))];

    console.log('Detected time slot labels:', slotLabels);

    if (slotLabels.length === 0) {
      appendRunLog(
        'NO_AVAILABILITY',
        `Date found (${selected.date.toDateString()}) but no visible time slot texts`
      );
      return;
    }

    let confirmed = false;
    let confirmedSlotLabel = null;

    for (let i = 0; i < slotLabels.length; i++) {
      const slotLabel = slotLabels[i];

      console.log(`25. Trying slot ${i + 1}/${slotLabels.length}: ${slotLabel}`);

      const slotTextLocator = page.getByText(
        new RegExp(`^${escapeRegex(slotLabel)}$`, 'i')
      ).first();

      await slotTextLocator.waitFor({ state: 'visible', timeout: 10000 });
      await slotTextLocator.click();
      await page.waitForTimeout(1000);

      const confirmButton = page.getByRole('button', { name: /^confirm$/i }).first();

      const confirmVisible = await confirmButton.isVisible().catch(() => false);
      const confirmDisabled = confirmVisible
        ? await confirmButton.isDisabled().catch(() => true)
        : true;

      console.log(`Confirm visible: ${confirmVisible}, disabled: ${confirmDisabled}`);

      if (!confirmVisible || confirmDisabled) {
        console.log(`Slot ${slotLabel} is not confirmable. Trying next slot...`);
        continue;
      }

      console.log(`26. Clicking Confirm for slot ${slotLabel}...`);
      await confirmButton.click();
      await page.waitForTimeout(3000);

      const currentUrlAfterConfirm = page.url();
      const afterConfirmText = await page.locator('body').innerText();

      if (/unavailable|no longer available|not available|slot not available/i.test(afterConfirmText)) {
        console.log(`Slot ${slotLabel} became unavailable after confirm. Trying next slot...`);

        const cancelButton = page.getByRole('button', { name: /^cancel$/i }).first();
        if (await cancelButton.isVisible().catch(() => false)) {
          await cancelButton.click().catch(() => {});
          await page.waitForTimeout(1000);
        }

        continue;
      }

      console.log(`Slot ${slotLabel} appears to be accepted.`);
      console.log('Current URL after confirm:', currentUrlAfterConfirm);
      console.log(afterConfirmText);

      confirmed = true;
      confirmedSlotLabel = slotLabel;
      break;
    }

    if (!confirmed) {
      appendRunLog(
        'NO_AVAILABILITY',
        `Date found (${selected.date.toDateString()}) but no confirmable time slot`
      );
      return;
    }

    console.log('27. Filling appointment contact form...');

    const firstNameBox = page.getByRole('textbox', { name: /first name/i });
    await firstNameBox.waitFor({ state: 'visible', timeout: 15000 });
    await firstNameBox.fill(process.env.FIRST_NAME);

    const lastNameBox = page.getByRole('textbox', { name: /last name/i });
    await lastNameBox.fill(process.env.LAST_NAME);

    const emailBox = page.getByRole('textbox', { name: /email address/i });
    await emailBox.fill(process.env.EMAIL_ADDRESS);

    const phoneBox = page.getByRole('textbox', { name: /phone number/i });
    await phoneBox.fill(process.env.PHONE_NUMBER);

    console.log('28. Clicking Continue...');
    await page.getByRole('button', { name: /^continue$/i }).click();
    await page.waitForTimeout(3000);

    if (process.env.AUTO_SUBMIT !== 'true') {
      console.log('AUTO_SUBMIT is false. Stopping before final submission.');
      appendRunLog(
        'FOUND_AND_STOPPED',
        `Location=${locationName}, Date=${selected.date.toDateString()}, Time=${confirmedSlotLabel}`
      );
      return;
    }

    console.log('29. Clicking "Schedule Appointment"...');
    await page.getByRole('button', { name: /schedule appointment/i }).click();
    await page.waitForTimeout(5000);

    console.log('30. Final URL:');
    console.log(page.url());

    console.log('31. Final page text:');
    const finalText = await page.locator('body').innerText();
    console.log(finalText);

    console.log('Booking flow completed.');
    console.log(`Booked slot: ${confirmedSlotLabel}`);

    appendRunLog(
      'BOOKED_SUCCESS',
      `Location=${locationName}, Date=${selected.date.toDateString()}, Time=${confirmedSlotLabel}`
    );
  } catch (error) {
    console.error('Script failed:', error);
    appendRunLog('ERROR_OR_STUCK', error.message || 'Unknown error');
  } finally {
    clearTimeout(forceCloseTimer);
    await browser.close().catch(() => {});
  }
}

main()
  .then(() => {
    console.log('Run finished.');
    process.exit(0);
  })
  .catch((error) => {
    console.error('Fatal error:', error);
    process.exit(1);
  });