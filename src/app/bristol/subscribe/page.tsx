import SubscribePage from "@/components/SubscribePage";

export default function Page() {
  return (
    <SubscribePage
      name="Bristol"
      regionPath="/bristol"
      calendarName="bristolcontactimprov@gmail.com"
      icsHttpsUrl="https://cicalendar.uk/subscribe.ics?bristol=all"
    />
  );
}
