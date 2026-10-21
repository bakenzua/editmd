.PHONY: build install check run clean

build:
	scripts/build.sh

install: build
	scripts/install.sh

check: build
	scripts/check.sh

run: build
	open build/editmd.app

clean:
	rm -rf build .build
