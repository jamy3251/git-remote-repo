#pragma once
#include "CoreMinimal.h"

// story.json 을 읽은 결과. 화면, 액터와 무관한 순수 자료다.
struct FLLFact
{
	FString Id, Who, Topic, Call, CallSound;
	FString True, TrueSound, Again, AgainSound, Fake, FakeSound;
	FString Recap, RecapBy;
	bool bPublic = false;
};

struct FLLLine
{
	FString Speaker, Text, If;
	TArray<FString> Facts, Leak;
	bool bShout = false;
};

struct FLLRoad
{
	TArray<FString> Far, Taken, Walk;
	FString Glare, GlareFake, TakenFake, Left, Doubt, DoubtOk, DoubtBad, DoubtFake;
};

struct FLLEvening
{
	FString Title, Note;
	TMap<FString, TArray<FLLLine>> Who;
};

struct LASTLIGHT_API FLLStory
{
	TMap<FString, FString> Names;
	TMap<FString, FLLFact> Facts;
	TMap<FString, FLLRoad> Road;
	TArray<FLLEvening> Evenings;
	TMap<FString, TArray<FLLLine>> Home;
	TArray<FLLLine> Rescue;

	bool Load(FString& OutError);
	/** road.json. 이름 붙은 대사 묶음과, 부를 수 있는 말을 Facts 에 더한다. */
	bool LoadRoad(TMap<FString, TArray<FLLLine>>& OutBook, FString& OutError);
	/** ring.json(G4). 말한 사람이 비면 열쇠 끝의 이름(r_d1_boran -> boran)이 말한다. */
	bool LoadRing(TMap<FString, TArray<FLLLine>>& OutBook, FString& OutError);
	FString NameOf(const FString& Id) const { const FString* N = Names.Find(Id); return N ? *N : Id; }
	/** tools/gen_audio.py 의 vid()와 같은 해시. */
	static FString VoiceId(const FString& Speaker, const FString& Text);
};
