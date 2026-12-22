/* coz-sanity: a tiny workload with one progress point, for checking Coz.
 * Usage: coz-sanity [seconds]   (default 10) */
#include <coz.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

static volatile unsigned long sink;

static void cheap(void)  { for (int i = 0; i < 2000; i++) sink += i; }
static void costly(void) { for (int i = 0; i < 40000; i++) sink ^= sink * 31 + i; }

int main(int argc, char **argv) {
	time_t end = time(NULL) + (argc > 1 ? atoi(argv[1]) : 10);
	while (time(NULL) < end) {
		cheap();
		costly();
		COZ_PROGRESS_NAMED("sanity");
	}
	printf("%lu\n", sink);
	return 0;
}
